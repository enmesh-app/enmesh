import { visibleFile } from "./file-visibility.js";
import { resolutionRoutes } from "./duplicate-resolution.js";
import { Hono } from "hono";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { decisionModelEnabled, DuplicateThumbnailPairSchema, type DuplicateThumbnailPair, type DuplicateThumbnailMatch } from "@enmesh/shared";
import { isRenderedThumbnail, matchDuplicateThumbnails, readMatchingThumbnail } from "../ai/duplicate-thumbnail-matching.js";
import { workspaceAiEnabled } from "../ai/workspace-consent.js";
import {
  TypeSafeApiError,
  triageDuplicatePair,
  type DuplicateTriageCandidate,
} from "../ai/typesafe.js";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import {
  duplicateGroupItems,
  duplicateGroups,
  fileEntries,
  geometryFingerprints,
  storageSources,
  withOrgTx,
  workspaceSettings,
} from "../db/index.js";
import { insertJobRow, publishLiveEvent } from "../jobs/queue.js";

const UuidSchema = z.string().uuid();

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

async function thumbnailMatchingEnabled(tx: OrgTx, orgId: string) {
  if (!config.typesafe.apiKey) return false;
  const [row] = await tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId));
  return decisionModelEnabled(row?.settings, "aiThumbnailMatchingEnabled");
}

export const duplicateRoutes = new Hono<{ Variables: AppVariables }>();
duplicateRoutes.use("*", requireAuth);
duplicateRoutes.route("/", resolutionRoutes);

function normalizeStem(filename: string): string {
  const dotIdx = filename.lastIndexOf(".");
  const base = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  return base.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export interface DedupScanResult {
  groupsCreated: number;
  byStage: Record<number, number>;
}

/**
 * Executes the full 7-stage geometry-aware duplicate detection pipeline inside `withOrgTx`
 * so PostgreSQL Row-Level Security (`tenant_isolation`) is enforced on every query:
 * - Stage 1/2: Exact SHA-256 byte duplicates (`auto_grouped`)
 * - Stage 3: Sorted archive manifest hash (`auto_grouped`)
 * - Stage 4: Canonical mesh hash across format conversions (`auto_grouped`)
 * - Stage 5: 128-dim pgvector PCA/D2 cosine similarity >= 0.96 (`open`)
 * - Stage 6: Multi-part assembly overlap Jaccard >= 0.5 (`open`)
 * - Stage 7: Folder / pack Jaccard similarity >= 0.6 (`open`)
 */
export async function runDedupScanForOrg(orgId: string): Promise<DedupScanResult> {
  return withOrgTx(orgId, async (tx) => {
    // Serialize concurrent dedup scans for the same workspace until transaction commit
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`enmesh_dedup_scan:${orgId}`}))`,
    );

    const files = await tx
      .select({
        id: fileEntries.id,
        storageSourceId: fileEntries.storageSourceId,
        sha256: fileEntries.sha256,
        relativePath: fileEntries.relativePath,
        filename: fileEntries.filename,
        category: fileEntries.category,
        parentArchiveId: fileEntries.parentArchiveId,
        dimensionsMm: fileEntries.dimensionsMm,
        extractedMetaJson: fileEntries.extractedMetaJson,
      })
      .from(fileEntries)
      .where(and(eq(fileEntries.orgId, orgId), visibleFile()));

    const fingerprints = await tx
      .select({
        fileEntryId: geometryFingerprints.fileEntryId,
        canonicalMeshHash: geometryFingerprints.canonicalMeshHash,
      })
      .from(geometryFingerprints)
      .where(and(eq(geometryFingerprints.orgId, orgId), sql`${geometryFingerprints.fileEntryId} IN (SELECT id FROM visible_file_entries WHERE org_id = ${orgId})`));

    const fileById = new Map(files.map((f) => [f.id, f]));
    const canonicalByFileId = new Map<string, string>();
    for (const fp of fingerprints) {
      if (fp.canonicalMeshHash) {
        canonicalByFileId.set(fp.fileEntryId, fp.canonicalMeshHash);
      }
    }
    const dimsById = new Map<string, [number, number, number]>();
    for (const f of files) {
      const d = f.dimensionsMm;
      if (d && Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.z)) {
        const sorted = [d.x, d.y, d.z].sort((a, b) => a - b) as [number, number, number];
        dimsById.set(f.id, sorted);
      }
    }
    const allSameScale = (members: string[]): boolean => {
      let ref: [number, number, number] | null = null;
      for (const id of members) {
        const d = dimsById.get(id);
        if (!d) continue;
        if (!ref) {
          ref = d;
          continue;
        }
        for (let axis = 0; axis < 3; axis++) {
          const denom = Math.max(ref[axis]!, d[axis]!, 1e-3);
          if (Math.abs(ref[axis]! - d[axis]!) / denom > 0.01) {
            return false;
          }
        }
      }
      return true;
    };

    const manifestHashOf = (id: string): string | null => {
      const meta = (fileById.get(id)?.extractedMetaJson ?? {}) as Record<string, unknown>;
      return typeof meta.archiveManifestHash === "string" && meta.archiveManifestHash.length > 0
        ? meta.archiveManifestHash
        : null;
    };

    const isHashBucketGroupStillValid = (
      matchStage: number,
      resolutionStatus: string,
      members: string[],
    ): boolean => {
      if (members.length < 2) return false;
      if (matchStage === 1) {
        const firstSha = fileById.get(members[0]!)?.sha256;
        if (!firstSha) return false;
        return members.every(
          (id) => !fileById.get(id)?.parentArchiveId && fileById.get(id)?.sha256 === firstSha,
        );
      }
      if (matchStage === 2) {
        const firstSha = fileById.get(members[0]!)?.sha256;
        if (!firstSha) return false;
        const hasArchived = members.some((id) => Boolean(fileById.get(id)?.parentArchiveId));
        return hasArchived && members.every((id) => fileById.get(id)?.sha256 === firstSha);
      }
      if (matchStage === 3) {
        const firstManifest = manifestHashOf(members[0]!);
        if (!firstManifest) return false;
        return members.every((id) => manifestHashOf(id) === firstManifest);
      }
      if (matchStage === 4) {
        const firstHash = canonicalByFileId.get(members[0]!);
        if (!firstHash) return false;
        const sameCanonical = members.every((id) => canonicalByFileId.get(id) === firstHash);
        if (!sameCanonical) return false;
        return resolutionStatus === "auto_grouped" ? allSameScale(members) : true;
      }
      return true;
    };

    // Revalidate open Stage 5 vector groups against current shape vectors so replaced
    // meshes that no longer meet the similarity threshold are retired automatically.
    await tx.execute(sql`
      DELETE FROM duplicate_groups g
      WHERE g.org_id = ${orgId}::uuid
        AND g.match_stage = 5
        AND g.resolution_status = 'open'
        AND NOT EXISTS (
          SELECT 1
          FROM duplicate_group_items d1
          JOIN duplicate_group_items d2
            ON d1.group_id = d2.group_id AND d1.file_entry_id < d2.file_entry_id
          JOIN geometry_fingerprints a
            ON a.org_id = g.org_id AND a.file_entry_id = d1.file_entry_id
          JOIN geometry_fingerprints b
            ON b.org_id = g.org_id AND b.file_entry_id = d2.file_entry_id
          WHERE d1.group_id = g.id
            AND a.shape_vector IS NOT NULL
            AND b.shape_vector IS NOT NULL
            AND (a.shape_vector <=> b.shape_vector) <= 0.04
        )
    `);

    // Existing pairs with their strongest recorded stage & status for idempotency + upgrades
    const existingGroups = await tx
      .select({
        id: duplicateGroups.id,
        matchStage: duplicateGroups.matchStage,
        resolutionStatus: duplicateGroups.resolutionStatus,
      })
      .from(duplicateGroups)
      .where(eq(duplicateGroups.orgId, orgId));

    const seenPairs = new Map<
      string,
      { matchStage: number; resolutionStatus: string; openGroupIds: Set<string> }
    >();
    const sameStageGroupByFile = new Map<string, string>();
    if (existingGroups.length > 0) {
      const groupMeta = new Map(existingGroups.map((g) => [g.id, g]));
      const existingItems = await tx
        .select({
          groupId: duplicateGroupItems.groupId,
          fileEntryId: duplicateGroupItems.fileEntryId,
        })
        .from(duplicateGroupItems)
        .where(
          inArray(
            duplicateGroupItems.groupId,
            existingGroups.map((g) => g.id),
          ),
        );
      const byGroup = new Map<string, string[]>();
      for (const item of existingItems) {
        const list = byGroup.get(item.groupId) ?? [];
        list.push(item.fileEntryId);
        byGroup.set(item.groupId, list);
      }

      const staleGroupIds: string[] = [];
      for (const g of existingGroups) {
        const members = byGroup.get(g.id) ?? [];
        const isActiveHashBucket =
          g.matchStage <= 4 &&
          (g.resolutionStatus === "auto_grouped" || g.resolutionStatus === "open");
        if (
          isActiveHashBucket &&
          !isHashBucketGroupStillValid(g.matchStage, g.resolutionStatus, members)
        ) {
          staleGroupIds.push(g.id);
        }
      }
      if (staleGroupIds.length > 0) {
        await tx
          .delete(duplicateGroups)
          .where(
            and(
              eq(duplicateGroups.orgId, orgId),
              inArray(duplicateGroups.id, staleGroupIds),
            ),
          );
        const staleSet = new Set(staleGroupIds);
        for (const gid of staleSet) {
          byGroup.delete(gid);
        }
      }

      for (const [gid, members] of byGroup.entries()) {
        const meta = groupMeta.get(gid);
        if (!meta) continue;
        if (
          meta.matchStage <= 4 &&
          (meta.resolutionStatus === "auto_grouped" || meta.resolutionStatus === "open")
        ) {
          for (const fid of members) {
            const key = `${meta.matchStage}:${fid}`;
            if (!sameStageGroupByFile.has(key)) {
              sameStageGroupByFile.set(key, gid);
            }
          }
        }
        for (let i = 0; i < members.length; i++) {
          for (let j = i + 1; j < members.length; j++) {
            const key = pairKey(members[i]!, members[j]!);
            const prev = seenPairs.get(key);
            if (!prev) {
              const openGroupIds = new Set<string>();
              if (meta.resolutionStatus === "open") openGroupIds.add(gid);
              seenPairs.set(key, {
                matchStage: meta.matchStage,
                resolutionStatus: meta.resolutionStatus,
                openGroupIds,
              });
            } else {
              if (meta.resolutionStatus === "open") {
                prev.openGroupIds.add(gid);
              }
              if (meta.matchStage < prev.matchStage) {
                prev.matchStage = meta.matchStage;
                prev.resolutionStatus = meta.resolutionStatus;
              }
            }
          }
        }
      }
    }

    const byStage: Record<number, number> = {};
    let groupsCreated = 0;

    const recordGroup = async (
      matchStage: number,
      confidence: number,
      resolutionStatus: "auto_grouped" | "open",
      members: string[],
    ) => {
      if (members.length < 2) return;
      let anyNewOrUpgraded = false;
      const supersededOpenGroupIds = new Set<string>();
      const pairKeys: string[] = [];
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const key = pairKey(members[i]!, members[j]!);
          pairKeys.push(key);
          const prev = seenPairs.get(key);
          const canUpgrade =
            prev !== undefined &&
            prev.resolutionStatus === "open" &&
            matchStage < prev.matchStage;
          if (canUpgrade) {
            for (const gid of prev.openGroupIds) {
              supersededOpenGroupIds.add(gid);
            }
          }
          if (!prev || canUpgrade) {
            anyNewOrUpgraded = true;
          }
        }
      }
      if (!anyNewOrUpgraded) return;

      // For hash-bucket stages (1-4), extend an existing same-stage group instead of
      // creating overlapping groups when additional copies are indexed later.
      const existingSameStageIds: string[] = [];
      if (matchStage <= 4) {
        const seenGid = new Set<string>();
        for (const fid of members) {
          const gid = sameStageGroupByFile.get(`${matchStage}:${fid}`);
          if (gid && !seenGid.has(gid)) {
            seenGid.add(gid);
            existingSameStageIds.push(gid);
          }
        }
      }

      const purgeDeletedGroupIds = (deletedIds: Iterable<string>) => {
        const deletedSet = new Set(deletedIds);
        if (deletedSet.size === 0) return;
        for (const [k, gid] of sameStageGroupByFile.entries()) {
          if (deletedSet.has(gid)) {
            sameStageGroupByFile.delete(k);
          }
        }
        for (const [pk, meta] of seenPairs.entries()) {
          for (const gid of deletedSet) {
            meta.openGroupIds.delete(gid);
          }
          if (meta.resolutionStatus === "open" && meta.openGroupIds.size === 0) {
            seenPairs.delete(pk);
          }
        }
      };

      if (supersededOpenGroupIds.size > 0) {
        await tx
          .delete(duplicateGroups)
          .where(
            and(
              eq(duplicateGroups.orgId, orgId),
              eq(duplicateGroups.resolutionStatus, "open"),
              inArray(duplicateGroups.id, [...supersededOpenGroupIds]),
            ),
          );
        purgeDeletedGroupIds(supersededOpenGroupIds);
      }

      let groupId: string;
      if (existingSameStageIds.length > 0) {
        groupId = existingSameStageIds[0]!;
        if (existingSameStageIds.length > 1) {
          const extraIds = existingSameStageIds.slice(1);
          await tx
            .delete(duplicateGroups)
            .where(
              and(
                eq(duplicateGroups.orgId, orgId),
                inArray(duplicateGroups.id, extraIds),
              ),
            );
          purgeDeletedGroupIds(extraIds);
        }
        await tx
          .update(duplicateGroups)
          .set({ resolutionStatus, confidence })
          .where(and(eq(duplicateGroups.orgId, orgId), eq(duplicateGroups.id, groupId)));
        await tx
          .insert(duplicateGroupItems)
          .values(
            members.map((fileEntryId) => ({
              groupId,
              fileEntryId,
              isPrimary: false,
            })),
          )
          .onConflictDoNothing();
      } else {
        const [group] = await tx
          .insert(duplicateGroups)
          .values({
            orgId,
            matchStage,
            confidence,
            resolutionStatus,
          })
          .returning({ id: duplicateGroups.id });

        if (!group) return;
        groupId = group.id;

        await tx
          .insert(duplicateGroupItems)
          .values(
            members.map((fileEntryId, idx) => ({
              groupId,
              fileEntryId,
              isPrimary: idx === 0,
            })),
          )
          .onConflictDoNothing();

        groupsCreated += 1;
        byStage[matchStage] = (byStage[matchStage] ?? 0) + 1;
      }

      if (matchStage <= 4) {
        for (const fid of members) {
          sameStageGroupByFile.set(`${matchStage}:${fid}`, groupId);
        }
      }

      for (const key of pairKeys) {
        const openGroupIds = new Set<string>();
        if (resolutionStatus === "open") openGroupIds.add(groupId);
        seenPairs.set(key, { matchStage, resolutionStatus, openGroupIds });
      }
    };

    // Stage 1 (loose-to-loose) & Stage 2 (archive-member / cross-archive) exact SHA-256 duplicates
    const bySha = new Map<string, string[]>();
    for (const f of files) {
      if (f.sha256) {
        const list = bySha.get(f.sha256) ?? [];
        list.push(f.id);
        bySha.set(f.sha256, list);
      }
    }
    for (const members of bySha.values()) {
      if (members.length >= 2) {
        const hasArchived = members.some((id) => Boolean(fileById.get(id)?.parentArchiveId));
        const stage = hasArchived ? 2 : 1;
        await recordGroup(stage, 1.0, "auto_grouped", members);
      }
    }

    // Stage 3: Sorted archive manifest hash
    const byManifest = new Map<string, string[]>();
    for (const f of files) {
      const meta = (f.extractedMetaJson ?? {}) as Record<string, unknown>;
      const hash = typeof meta.archiveManifestHash === "string" ? meta.archiveManifestHash : null;
      if (hash) {
        const list = byManifest.get(hash) ?? [];
        list.push(f.id);
        byManifest.set(hash, list);
      }
    }
    for (const members of byManifest.values()) {
      if (members.length >= 2) {
        await recordGroup(3, 0.95, "open", members);
      }
    }

    // Stage 4: Canonical mesh hash (auto_grouped only when physical dimensions also match within 1%)
    const byCanonical = new Map<string, string[]>();
    for (const fp of fingerprints) {
      if (fp.canonicalMeshHash) {
        const list = byCanonical.get(fp.canonicalMeshHash) ?? [];
        list.push(fp.fileEntryId);
        byCanonical.set(fp.canonicalMeshHash, list);
      }
    }
    for (const members of byCanonical.values()) {
      if (members.length >= 2) {
        const status = allSameScale(members) ? "auto_grouped" : "open";
        await recordGroup(4, 0.98, status, members);
      }
    }

    // Stage 5: 128-dim pgvector HNSW-backed top-K nearest neighbors (>= 0.96 cosine similarity),
    // excluding already-covered or resolved pairs before LIMIT
    const vectorMatches = await tx.execute(sql`
      SELECT
        a.file_entry_id AS file_a,
        nn.file_entry_id AS file_b,
        (1.0 - nn.dist)::float8 AS similarity
      FROM geometry_fingerprints a
      JOIN visible_file_entries fa ON fa.id = a.file_entry_id AND fa.org_id = a.org_id
      CROSS JOIN LATERAL (
        SELECT
          b.file_entry_id,
          (b.shape_vector <=> a.shape_vector) AS dist
        FROM geometry_fingerprints b
        JOIN visible_file_entries fb ON fb.id = b.file_entry_id AND fb.org_id = b.org_id
        WHERE b.org_id = a.org_id
          AND b.shape_vector IS NOT NULL
          AND b.file_entry_id <> a.file_entry_id
          AND NOT EXISTS (
            SELECT 1
            FROM duplicate_group_items d1
            JOIN duplicate_group_items d2 ON d1.group_id = d2.group_id
            JOIN duplicate_groups g ON g.id = d1.group_id
            WHERE g.org_id = ${orgId}::uuid
              AND d1.file_entry_id = a.file_entry_id
              AND d2.file_entry_id = b.file_entry_id
              AND (g.match_stage <= 5 OR g.resolution_status <> 'open')
          )
        ORDER BY b.shape_vector <=> a.shape_vector
        LIMIT 10
      ) nn
      WHERE a.org_id = ${orgId}::uuid
        AND a.shape_vector IS NOT NULL
        AND a.file_entry_id < nn.file_entry_id
        AND nn.dist <= 0.04
      ORDER BY similarity DESC
      LIMIT 500
    `);
    for (const row of vectorMatches.rows as Array<{
      file_a: string;
      file_b: string;
      similarity: number;
    }>) {
      const sim = Math.max(0, Math.min(1, Number(row.similarity)));
      await recordGroup(5, sim, "open", [row.file_a, row.file_b]);
    }

    // Stage 6: Multi-part assembly overlap (Jaccard >= 0.5)
    const assemblies: Array<{ id: string; names: Set<string> }> = [];
    for (const f of files) {
      const meta = (f.extractedMetaJson ?? {}) as Record<string, unknown>;
      const parts = Array.isArray(meta.assemblyParts) ? meta.assemblyParts : [];
      const names = new Set<string>();
      for (const p of parts) {
        if (p && typeof p === "object" && typeof (p as { name?: unknown }).name === "string") {
          const clean = ((p as { name: string }).name).trim().toLowerCase();
          if (clean) names.add(clean);
        }
      }
      if (names.size >= 2) {
        assemblies.push({ id: f.id, names });
      }
    }
    for (let i = 0; i < assemblies.length; i++) {
      for (let j = i + 1; j < assemblies.length; j++) {
        const a = assemblies[i]!;
        const b = assemblies[j]!;
        let inter = 0;
        for (const n of a.names) {
          if (b.names.has(n)) inter += 1;
        }
        const union = a.names.size + b.names.size - inter;
        if (union > 0 && inter / union >= 0.5) {
          await recordGroup(6, inter / union, "open", [a.id, b.id]);
        }
      }
    }

    // Stage 7: Folder / pack Jaccard similarity (>= 0.6 over normalized filename stems)
    const packs = new Map<string, { archiveId: string | null; stems: Map<string, string> }>();
    for (const f of files) {
      if (f.category === "archive") continue;
      const stem = normalizeStem(f.filename);
      if (!stem) continue;
      let key: string | null = null;
      if (f.parentArchiveId) {
        key = `archive:${f.parentArchiveId}`;
      } else {
        const slash = f.relativePath.lastIndexOf("/");
        if (slash > 0) {
          key = `folder:${f.storageSourceId}:${f.relativePath.slice(0, slash)}`;
        }
      }
      if (!key) continue;
      const existing = packs.get(key) ?? {
        archiveId: f.parentArchiveId ?? null,
        stems: new Map<string, string>(),
      };
      if (!existing.stems.has(stem)) {
        existing.stems.set(stem, f.id);
      }
      packs.set(key, existing);
    }
    const packList = [...packs.values()].filter((p) => p.stems.size >= 2);
    for (let i = 0; i < packList.length; i++) {
      for (let j = i + 1; j < packList.length; j++) {
        const a = packList[i]!;
        const b = packList[j]!;
        const sharedStems: string[] = [];
        for (const s of a.stems.keys()) {
          if (b.stems.has(s)) sharedStems.push(s);
        }
        const inter = sharedStems.length;
        const union = a.stems.size + b.stems.size - inter;
        if (union > 0 && inter / union >= 0.6) {
          if (a.archiveId && b.archiveId) {
            await recordGroup(7, inter / union, "open", [a.archiveId, b.archiveId]);
          } else {
            // Emit one per-model pair for each shared stem so unrelated parts are never conflated
            for (const s of sharedStems) {
              const idA = a.stems.get(s);
              const idB = b.stems.get(s);
              if (idA && idB && idA !== idB) {
                await recordGroup(7, inter / union, "open", [idA, idB]);
              }
            }
          }
        }
      }
    }

    return { groupsCreated, byStage };
  });
}

duplicateRoutes.post("/scan", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required to run duplicate scans" }, 403);
  }
  const { orgId } = principal;
  const sync = c.req.query("sync") === "true";

  if (sync) {
    const result = await runDedupScanForOrg(orgId);
    return c.json(result, 200);
  }

  const job = await withOrgTx(orgId, (tx) =>
    insertJobRow(tx, {
      orgId,
      jobType: "run_dedup_scan",
      lane: "analysis",
      payload: { orgId },
    }),
  );
  if (job) {
    await publishLiveEvent({
      type: "job.queued",
      orgId,
      jobId: job.id,
      message: "Queued run_dedup_scan",
      timestamp: new Date().toISOString(),
    });
  }
  return c.json({ job }, 202);
});

duplicateRoutes.get("/", async (c) => {
  const { orgId } = c.get("principal");
  const statusFilter = c.req.query("status");
  const stageParam = c.req.query("stage");
  const stageFilter = stageParam ? Number.parseInt(stageParam, 10) : null;
  const rawLimit = Number.parseInt(c.req.query("limit") ?? "50", 10);
  const rawOffset = Number.parseInt(c.req.query("offset") ?? "0", 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  const result = await withOrgTx(orgId, async (tx) => {
    const thumbnailMatching = statusFilter === "review" && await thumbnailMatchingEnabled(tx, orgId);
    const conds = [eq(duplicateGroups.orgId, orgId)];
    if (statusFilter === "review") {
      conds.push(inArray(duplicateGroups.resolutionStatus, ["open", "auto_grouped"]));
      conds.push(sql`EXISTS (
        SELECT 1 FROM duplicate_group_items i JOIN visible_file_entries f ON f.id = i.file_entry_id
        WHERE i.group_id = ${duplicateGroups.id} AND f.org_id = ${orgId} OFFSET 1
      )`);
    } else if (statusFilter) {
      conds.push(eq(duplicateGroups.resolutionStatus, statusFilter));
    }
    if (stageFilter && Number.isFinite(stageFilter)) {
      conds.push(eq(duplicateGroups.matchStage, stageFilter));
    }

    const whereClause = and(...conds);
    const [countRow] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(duplicateGroups)
      .where(whereClause);

    const groupRows = await tx
      .select()
      .from(duplicateGroups)
      .where(whereClause)
      .orderBy(desc(duplicateGroups.confidence), desc(duplicateGroups.createdAt), duplicateGroups.id)
      .limit(limit)
      .offset(offset);

    if (groupRows.length === 0) {
      return { items: [], total: countRow?.total ?? 0, thumbnailMatching };
    }

    const itemRows = await tx
      .select({
        groupId: duplicateGroupItems.groupId,
        fileEntryId: duplicateGroupItems.fileEntryId,
        isPrimary: duplicateGroupItems.isPrimary,
        sourceKind: storageSources.kind,
        sourceName: storageSources.name,
        parentArchiveId: fileEntries.parentArchiveId,
        innerPath: fileEntries.innerPath,
        usageRights: fileEntries.usageRights,
        rightsHolder: fileEntries.rightsHolder,
        licenseSpdx: fileEntries.licenseSpdx,
        filename: fileEntries.filename,
        relativePath: fileEntries.relativePath,
        format: fileEntries.format,
        sizeBytes: fileEntries.sizeBytes,
        dimensionsMm: fileEntries.dimensionsMm,
        thumbnailKey: fileEntries.thumbnailKey,
        nasSeenIn: fileEntries.nasSeenIn,
        extractedMetaJson: fileEntries.extractedMetaJson,
      })
      .from(duplicateGroupItems)
      .innerJoin(fileEntries, eq(fileEntries.id, duplicateGroupItems.fileEntryId))
      .innerJoin(storageSources, and(eq(storageSources.id, fileEntries.storageSourceId), eq(storageSources.orgId, orgId)))
      .where(and(eq(fileEntries.orgId, orgId), statusFilter === "review" ? visibleFile() : undefined,
        inArray(
          duplicateGroupItems.groupId,
          groupRows.map((g) => g.id),
        ),
      )).orderBy(desc(duplicateGroupItems.isPrimary), fileEntries.filename, fileEntries.id);

    const byGroup = new Map<string, typeof itemRows>();
    for (const item of itemRows) {
      const list = byGroup.get(item.groupId) ?? [];
      list.push(item);
      byGroup.set(item.groupId, list);
    }

    return {
      items: groupRows.map((g) => ({
        ...g,
        items: byGroup.get(g.id) ?? [],
      })),
      total: countRow?.total ?? groupRows.length,
      thumbnailMatching,
    };
  });

  return c.json({ items: result.items, total: result.total, limit, offset, thumbnailMatching: result.thumbnailMatching });
});

async function loadThumbnailPair(tx: OrgTx, orgId: string, groupId: string, [left, right]: DuplicateThumbnailPair) {
  const { rows } = await tx.execute<{
    matchStage: number;
    cosineSimilarity: number | null;
    leftKey: string | null;
    rightKey: string | null;
    leftSha: string | null;
    rightSha: string | null;
  }>(sql`
    SELECT g.match_stage AS "matchStage", nullif(1 - (fa.shape_vector <=> fb.shape_vector), 'NaN'::float8) AS "cosineSimilarity",
      a.thumbnail_key AS "leftKey", b.thumbnail_key AS "rightKey", a.sha256 AS "leftSha", b.sha256 AS "rightSha"
    FROM duplicate_groups g
    JOIN duplicate_group_items ia ON ia.group_id = g.id AND ia.file_entry_id = ${left}::uuid
    JOIN duplicate_group_items ib ON ib.group_id = g.id AND ib.file_entry_id = ${right}::uuid
    JOIN file_entries a ON a.org_id = g.org_id AND a.id = ia.file_entry_id
    JOIN file_entries b ON b.org_id = g.org_id AND b.id = ib.file_entry_id
    JOIN geometry_fingerprints fa ON fa.org_id = g.org_id AND fa.file_entry_id = a.id
    JOIN geometry_fingerprints fb ON fb.org_id = g.org_id AND fb.file_entry_id = b.id
    WHERE g.id = ${groupId}::uuid AND g.org_id = ${orgId}::uuid
      AND g.resolution_status IN ('open', 'auto_grouped')
      AND (g.match_stage = 4 AND fa.canonical_mesh_hash = fb.canonical_mesh_hash
        OR g.match_stage = 5 AND (fa.shape_vector <=> fb.shape_vector) <= 0.04)
      AND a.sha256 IS NOT NULL AND b.sha256 IS NOT NULL AND a.trash_state IS NULL AND b.trash_state IS NULL
      AND (SELECT count(*) FROM visible_file_entries v WHERE v.org_id = g.org_id AND v.id IN (a.id, b.id)) = 2
    FOR SHARE OF a, b
  `);
  return rows[0];
}

duplicateRoutes.post("/:groupId/thumbnail-match", async (c) => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const group = UuidSchema.safeParse(c.req.param("groupId"));
  const selected = DuplicateThumbnailPairSchema.safeParse(await c.req.json().catch(() => null));
  if (!group.success || !selected.success) return c.json({ error: "Select two files in a duplicate group." }, 400);
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Workspace write access required." }, 403);
  }
  const groupId = group.data;
  const pair: DuplicateThumbnailPair = [selected.data[0].toLowerCase(), selected.data[1].toLowerCase()];
  const snapshot = await withOrgTx(orgId, async tx => {
    if (!await thumbnailMatchingEnabled(tx, orgId)) return "disabled";
    const current = await loadThumbnailPair(tx, orgId, groupId, pair);
    if (!current) return null;
    const { leftKey, rightKey } = current;
    const images = isRenderedThumbnail(orgId, pair[0], leftKey) && isRenderedThumbnail(orgId, pair[1], rightKey)
      ? await Promise.all([leftKey, rightKey].map(key => readMatchingThumbnail(config.derivativesDir, key)))
      : [];
    return { current, images };
  });
  if (snapshot === "disabled") return c.json({ error: "Thumbnail matching is off for this workspace." }, 403);
  if (!snapshot) return c.json({ error: "This pair no longer qualifies for thumbnail matching." }, 409);

  const { matchStage, cosineSimilarity } = snapshot.current;
  const evidence = { matchStage, cosineSimilarity };
  const [left, right] = snapshot.images;
  if (!left || !right) {
    return c.json<DuplicateThumbnailMatch>({ pair, evidence, status: "unavailable", reason: "preview_unavailable" });
  }
  let match;
  try {
    match = await matchDuplicateThumbnails(config.typesafe, [left, right], evidence);
  } catch (error) {
    if (!(error instanceof TypeSafeApiError)) throw error;
    return c.json<DuplicateThumbnailMatch>({ pair, evidence, status: "unavailable", reason: "provider_unavailable" });
  }
  const unchanged = await withOrgTx(orgId, async tx => {
    if (!await thumbnailMatchingEnabled(tx, orgId)) return false;
    const current = await loadThumbnailPair(tx, orgId, groupId, pair);
    return current?.leftSha === snapshot.current.leftSha && current.rightSha === snapshot.current.rightSha &&
      current.leftKey === snapshot.current.leftKey && current.rightKey === snapshot.current.rightKey &&
      current.matchStage === matchStage && current.cosineSimilarity === cosineSimilarity;
  });
  if (!unchanged) return c.json({ error: "The pair or workspace configuration changed. Compare the current pair again." }, 409);
  return c.json<DuplicateThumbnailMatch>({ pair, evidence, status: "matched", ...match });
});

duplicateRoutes.post("/:groupId/triage", async (c) => {
  const { orgId } = c.get("principal");
  const groupId = c.req.param("groupId");
  if (!UuidSchema.safeParse(groupId).success) {
    return c.json({ error: "Duplicate group not found" }, 404);
  }
  if (!config.typesafe.apiKey) {
    return c.json(
      { error: "Duplicate triage is unavailable. Set TYPESAFE_API_KEY on the server." },
      503,
    );
  }

  const groupData = await withOrgTx(orgId, async (tx) => {
    if (!await workspaceAiEnabled(tx, orgId)) return "disabled";
    const [group] = await tx
      .select()
      .from(duplicateGroups)
      .where(and(eq(duplicateGroups.id, groupId), eq(duplicateGroups.orgId, orgId)))
      .limit(1);
    if (!group) return null;

    const items = await tx
      .select({
        id: fileEntries.id,
        filename: fileEntries.filename,
        relativePath: fileEntries.relativePath,
        format: fileEntries.format,
        sizeBytes: fileEntries.sizeBytes,
        dimensionsMm: fileEntries.dimensionsMm,
        extractedMetaJson: fileEntries.extractedMetaJson,
      })
      .from(duplicateGroupItems)
      .innerJoin(fileEntries, eq(fileEntries.id, duplicateGroupItems.fileEntryId))
      .where(eq(duplicateGroupItems.groupId, group.id))
      .orderBy(desc(duplicateGroupItems.isPrimary), fileEntries.id);

    let geometryCosineSimilarity: number | null = null;
    if (items.length >= 2) {
      const simRes = await tx.execute<{ similarity: number | string }>(sql`
        SELECT (1 - (a.shape_vector <=> b.shape_vector)) AS similarity
        FROM geometry_fingerprints a
      JOIN visible_file_entries fa ON fa.id = a.file_entry_id AND fa.org_id = a.org_id
        JOIN geometry_fingerprints b ON b.org_id = a.org_id
        WHERE a.org_id = ${orgId}::uuid
          AND a.file_entry_id = ${items[0]!.id}::uuid
          AND b.file_entry_id = ${items[1]!.id}::uuid
          AND a.shape_vector IS NOT NULL
          AND b.shape_vector IS NOT NULL
        LIMIT 1
      `);
      const rawSim = simRes.rows[0]?.similarity;
      if (rawSim !== undefined && rawSim !== null) {
        const parsed = Number(rawSim);
        if (Number.isFinite(parsed)) {
          geometryCosineSimilarity = parsed;
        }
      }
    }

    return { group, items, geometryCosineSimilarity };
  });

  if (groupData === "disabled") return c.json({ error: "Workspace AI is off." }, 403);
  if (!groupData || groupData.items.length < 2) {
    return c.json({ error: "Duplicate group needs at least 2 files for triage" }, 404);
  }

  const toCandidate = (item: (typeof groupData.items)[number]): DuplicateTriageCandidate => {
    const meta = (item.extractedMetaJson ?? {}) as Record<string, unknown>;
    return {
      id: item.id,
      filename: item.filename,
      relativePath: item.relativePath,
      format: item.format,
      sizeBytes: item.sizeBytes,
      triangleCount: typeof meta.triangleCount === "number" ? meta.triangleCount : null,
      dimensionsMm: item.dimensionsMm,
    };
  };

  try {
    const result = await triageDuplicatePair(
      config.typesafe,
      toCandidate(groupData.items[0]!),
      toCandidate(groupData.items[1]!),
      {
        matchStage: groupData.group.matchStage,
        matchConfidence: groupData.group.confidence,
        geometryCosineSimilarity: groupData.geometryCosineSimilarity,
      },
    );
    return c.json({ groupId, triage: result });
  } catch (err) {
    if (err instanceof TypeSafeApiError) {
      return c.json({ error: err.message }, 502);
    }
    throw err;
  }
});
