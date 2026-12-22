import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { eq, inArray, sql } from "drizzle-orm";
import { triageDuplicatePair, type FetchLike, type SystemOneRequestBody } from "../ai/typesafe.js";
import { createApp } from "../app.js";
import { config } from "../config.js";
import {
  apiKeys,
  duplicateGroupItems,
  duplicateGroups,
  modelSetItems,
  db,
  fileEntries,
  geometryFingerprints,
  memberships,
  organizations,
  pool,
  storageSources,
  users,
  withOrgTx,
  workspaceSettings,
} from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

const REQUIRE_DB_TESTS = process.env.ENMESH_REQUIRE_DB_TESTS === "1";

async function canConnectToPostgres(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

const dbReady = !!process.env.DATABASE_URL?.trim() && await canConnectToPostgres();
if (REQUIRE_DB_TESTS && !dbReady) {
  throw new Error(
    "ENMESH_REQUIRE_DB_TESTS=1 is set, but PostgreSQL is unreachable for dedup RLS integration tests.",
  );
}

function makeUnitVector(peakIndex: number, noise = 0): number[] {
  const vec = new Array<number>(128).fill(0.01);
  vec[peakIndex % 128] = 1.0;
  vec[(peakIndex + 1) % 128] = 0.2 + noise;
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  return vec.map((v) => v / norm);
}

describe.skipIf(!dbReady)("7-stage geometry dedup pipeline & RLS (#41)", () => {
  const app = createApp();
  const suffix = crypto.randomBytes(4).toString("hex");
  const orgIds: string[] = [];
  const userIds: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let tokenA = "";
  let tokenB = "";

  async function createWorkspace(label: string) {
    const [user] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email: `dedup-${label}-${suffix}@enmesh.test`,
        name: `Dedup ${label}`,
        isInstanceAdmin: false,
      })
      .returning();
    userIds.push(user!.id);

    const [org] = await db
      .insert(organizations)
      .values({
        name: `Dedup Org ${label} ${suffix}`,
        slug: `dedup-${label}-${suffix}`,
        isPersonal: false,
      })
      .returning();
    orgIds.push(org!.id);

    await withOrgTx(org!.id, (tx) =>
      tx.insert(memberships).values({
        orgId: org!.id,
        userId: user!.id,
        role: "owner",
      }),
    );

    const rawToken = `enm_dedup_${label}_${crypto.randomBytes(16).toString("hex")}`;
    const keyHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    await withOrgTx(org!.id, (tx) =>
      tx.insert(apiKeys).values({
        orgId: org!.id,
        userId: user!.id,
        name: `Dedup Key ${label}`,
        keyPrefix: rawToken.slice(0, 12),
        keyHash,
        scopes: ["catalog:read", "catalog:write"],
      }),
    );

    const [source] = await withOrgTx(org!.id, (tx) =>
      tx
        .insert(storageSources)
        .values({
          orgId: org!.id,
          name: `Source ${label}`,
          kind: "local_rw",
          isManagedInbox: true,
          configJson: { rootPath: `/tmp/enmesh-dedup-${label}-${suffix}` },
        })
        .returning(),
    );

    return { orgId: org!.id, sourceId: source!.id, token: rawToken };
  }

  beforeAll(async () => {
    await runMigrations();
    const wsA = await createWorkspace("a");
    const wsB = await createWorkspace("b");
    orgAId = wsA.orgId;
    orgBId = wsB.orgId;
    tokenA = wsA.token;
    tokenB = wsB.token;

    // Seed Org A with examples covering Stages 1, 3, 4, 5, 6, and 7
    await withOrgTx(orgAId, async (tx) => {
      // Stage 1: exact SHA-256 duplicate
      await tx.insert(fileEntries).values([
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "s1/copy1.stl",
          filename: "copy1.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: 1000,
          sha256: `sha-exact-${suffix}`,
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "s1/copy2.stl",
          filename: "copy2.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: 1000,
          sha256: `sha-exact-${suffix}`,
        },
      ]);

      // Stage 3: sorted archive manifest hash
      await tx.insert(fileEntries).values([
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "packs/packA.zip",
          filename: "packA.zip",
          format: "zip",
          category: "archive",
          sizeBytes: 5000,
          extractedMetaJson: { archiveManifestHash: `manifest-${suffix}` },
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "packs/packB.7z",
          filename: "packB.7z",
          format: "7z",
          category: "archive",
          sizeBytes: 4200,
          extractedMetaJson: { archiveManifestHash: `manifest-${suffix}` },
        },
      ]);

      // Stage 4: canonical mesh hash across format conversion
      const [s4a, s4b] = await tx
        .insert(fileEntries)
        .values([
          {
            orgId: orgAId,
            storageSourceId: wsA.sourceId,
            relativePath: "s4/part.stl",
            filename: "part.stl",
            format: "stl",
            category: "mesh",
            sizeBytes: 2000,
          },
          {
            orgId: orgAId,
            storageSourceId: wsA.sourceId,
            relativePath: "s4/part.3mf",
            filename: "part.3mf",
            format: "3mf",
            category: "mesh",
            sizeBytes: 1800,
          },
        ])
        .returning();
      await tx.insert(geometryFingerprints).values([
        { orgId: orgAId, fileEntryId: s4a!.id, canonicalMeshHash: `canon-${suffix}`, triCount: 120 },
        { orgId: orgAId, fileEntryId: s4b!.id, canonicalMeshHash: `canon-${suffix}`, triCount: 120 },
      ]);

      // Stage 5: 128-dim pgvector cosine similarity >= 0.96
      const [s5a, s5b] = await tx
        .insert(fileEntries)
        .values([
          {
            orgId: orgAId,
            storageSourceId: wsA.sourceId,
            relativePath: "s5/gear_orig.stl",
            filename: "gear_orig.stl",
            format: "stl",
            category: "mesh",
            sizeBytes: 3000,
          },
          {
            orgId: orgAId,
            storageSourceId: wsA.sourceId,
            relativePath: "s5/gear_presupported.stl",
            filename: "gear_presupported.stl",
            format: "stl",
            category: "mesh",
            sizeBytes: 3600,
          },
        ])
        .returning();
      const vecA = `[${makeUnitVector(10, 0).map((v) => v.toFixed(6)).join(",")}]`;
      const vecB = `[${makeUnitVector(10, 0.01).map((v) => v.toFixed(6)).join(",")}]`;
      await tx.execute(sql`
        INSERT INTO geometry_fingerprints (org_id, file_entry_id, shape_vector, tri_count)
        VALUES
          (${orgAId}::uuid, ${s5a!.id}::uuid, ${vecA}::vector(128), 400),
          (${orgAId}::uuid, ${s5b!.id}::uuid, ${vecB}::vector(128), 650)
      `);

      // Stage 6: multi-part assembly overlap
      await tx.insert(fileEntries).values([
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "s6/assembly_v1.step",
          filename: "assembly_v1.step",
          format: "step",
          category: "cad",
          sizeBytes: 8000,
          extractedMetaJson: {
            assemblyParts: [
              { id: "node-0", name: "Housing Base" },
              { id: "node-1", name: "Drive Flange" },
              { id: "node-2", name: "Top Lid" },
            ],
          },
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "s6/assembly_v2.step",
          filename: "assembly_v2.step",
          format: "step",
          category: "cad",
          sizeBytes: 8200,
          extractedMetaJson: {
            assemblyParts: [
              { id: "node-0", name: "Housing Base" },
              { id: "node-1", name: "Drive Flange" },
            ],
          },
        },
      ]);

      // Stage 7: folder pack Jaccard overlap
      await tx.insert(fileEntries).values([
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "folderA/knight_torso.stl",
          filename: "knight_torso.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: 1100,
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "folderA/knight_shield.stl",
          filename: "knight_shield.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: 1100,
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "folderB/knight_torso.obj",
          filename: "knight_torso.obj",
          format: "obj",
          category: "mesh",
          sizeBytes: 1200,
        },
        {
          orgId: orgAId,
          storageSourceId: wsA.sourceId,
          relativePath: "folderB/knight_shield.obj",
          filename: "knight_shield.obj",
          format: "obj",
          category: "mesh",
          sizeBytes: 1200,
        },
      ]);
    });
  });

  afterAll(async () => {
    for (const id of orgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of userIds) {
      await db.delete(users).where(eq(users.id, id));
    }
  });

  it("populates duplicate_groups across all stages with idempotency and strict workspace RLS", async () => {
    const scanRes = await app.request("/api/v1/duplicates/scan?sync=true", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(scanRes.status).toBe(200);
    const scanBody = (await scanRes.json()) as {
      groupsCreated: number;
      byStage: Record<string, number>;
    };
    expect(scanBody.groupsCreated).toBeGreaterThanOrEqual(7);
    expect(scanBody.byStage["1"]).toBe(1);
    expect(scanBody.byStage["3"]).toBe(1);
    expect(scanBody.byStage["4"]).toBe(1);
    expect(scanBody.byStage["5"]).toBe(1);
    expect(scanBody.byStage["6"]).toBe(1);
    expect(scanBody.byStage["7"]).toBe(2);

    // Re-running scan is idempotent
    const rescanRes = await app.request("/api/v1/duplicates/scan?sync=true", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(rescanRes.status).toBe(200);
    expect(((await rescanRes.json()) as { groupsCreated: number }).groupsCreated).toBe(0);

    // Org A lists groups with accurate resolution_status (Stages 1-4 auto_grouped, 5-7 open)
    const listA = await app.request("/api/v1/duplicates", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(listA.status).toBe(200);
    const groupsA = ((await listA.json()) as { items: Array<{ matchStage: number; resolutionStatus: string }> }).items;
    expect(groupsA.find((g) => g.matchStage === 1)?.resolutionStatus).toBe("auto_grouped");
    expect(groupsA.find((g) => g.matchStage === 3)?.resolutionStatus).toBe("open");
    expect(groupsA.find((g) => g.matchStage === 4)?.resolutionStatus).toBe("auto_grouped");
    expect(groupsA.find((g) => g.matchStage === 5)?.resolutionStatus).toBe("open");
    expect(groupsA.find((g) => g.matchStage === 6)?.resolutionStatus).toBe("open");
    expect(groupsA.find((g) => g.matchStage === 7)?.resolutionStatus).toBe("open");

    // Org B cannot see any of Org A's duplicate groups (PostgreSQL RLS)
    const listB = await app.request("/api/v1/duplicates", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(listB.status).toBe(200);
    expect(((await listB.json()) as { items: unknown[] }).items).toHaveLength(0);

    // Adding a 3rd copy with the same SHA-256 extends the existing Stage 1 group instead of duplicating it
    await withOrgTx(orgAId, async (tx) => {
      const [first] = await tx
        .select({ storageSourceId: fileEntries.storageSourceId })
        .from(fileEntries)
        .where(eq(fileEntries.relativePath, "s1/copy1.stl"))
        .limit(1);
      await tx.insert(fileEntries).values({
        orgId: orgAId,
        storageSourceId: first!.storageSourceId,
        relativePath: "s1/copy3.stl",
        filename: "copy3.stl",
        format: "stl",
        category: "mesh",
        sizeBytes: 1000,
        sha256: `sha-exact-${suffix}`,
      });
    });
    const extendScan = await app.request("/api/v1/duplicates/scan?sync=true", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(extendScan.status).toBe(200);
    expect(((await extendScan.json()) as { groupsCreated: number }).groupsCreated).toBe(0);
    const listAfterExtend = await app.request("/api/v1/duplicates?stage=1", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const stage1AfterExtend = (
      (await listAfterExtend.json()) as { items: Array<{ items: unknown[] }> }
    ).items;
    expect(stage1AfterExtend).toHaveLength(1);
    expect(stage1AfterExtend[0]!.items).toHaveLength(3);

    // Replacing a Stage 1 file's content invalidates the stale 3-member auto_grouped group on rescan
    // and re-groups the remaining 2 identical copies cleanly
    await withOrgTx(orgAId, async (tx) => {
      await tx
        .update(fileEntries)
        .set({ sha256: `sha-replaced-${suffix}` })
        .where(eq(fileEntries.relativePath, "s1/copy1.stl"));
    });
    const postReplaceScan = await app.request("/api/v1/duplicates/scan?sync=true", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(postReplaceScan.status).toBe(200);
    const listAfterReplace = await app.request("/api/v1/duplicates?stage=1", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const stage1AfterReplace = (
      (await listAfterReplace.json()) as { items: Array<{ items: Array<{ relativePath: string }> }> }
    ).items;
    expect(stage1AfterReplace).toHaveLength(1);
    expect(stage1AfterReplace[0]!.items).toHaveLength(2);
    expect(stage1AfterReplace[0]!.items.map((i) => i.relativePath)).not.toContain("s1/copy1.stl");
  });

  it("supports optional multimodal duplicate triage before merge prompts", async () => {
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          model: "fixture-model",
          answers: {
            relationship: {
              type: "choice",
              choice: "presupported_variant",
              confidence: 0.94,
              probabilities: {
                exact_duplicate: 0.03,
                presupported_variant: 0.94,
                unsupported_variant: 0.02,
                distinct_remix: 0.01,
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const res = await triageDuplicatePair(
      {
        apiKey: "test-key",
        baseUrl: "https://api.typesafe.ai",
        model: "fixture-model",
        rerankEnabled: false,
        licenseTriageEnabled: false,
      },
      {
        id: "f1",
        filename: "dragon_bust.stl",
        relativePath: "minis/dragon_bust.stl",
        format: "stl",
        sizeBytes: 4_000_000,
        triangleCount: 120_000,
      },
      {
        id: "f2",
        filename: "dragon_bust_presupported.stl",
        relativePath: "minis/dragon_bust_presupported.stl",
        format: "stl",
        sizeBytes: 5_200_000,
        triangleCount: 165_000,
      },
      {
        matchStage: 5,
        matchConfidence: 0.975,
        geometryCosineSimilarity: 0.975,
      },
      mockFetch,
    );

    expect(res.verdict).toBe("presupported_variant");
    expect(res.confidence).toBeCloseTo(0.94, 2);
    expect(res.shouldPromptMerge).toBe(false);

    // Also verify null geometry similarity when vectors are unavailable (e.g., Stage 7 folder match)
    let capturedBody: Record<string, unknown> | null = null;
    const captureFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return mockFetch();
    };

    await triageDuplicatePair(
      {
        apiKey: "test-key",
        baseUrl: "https://api.typesafe.ai",
        model: "fixture-model",
        rerankEnabled: false,
        licenseTriageEnabled: false,
      },
      {
        id: "f1",
        filename: "dragon_bust.stl",
        relativePath: "pack_a/dragon_bust.stl",
        format: "stl",
        sizeBytes: 4_000_000,
      },
      {
        id: "f2",
        filename: "dragon_bust.stl",
        relativePath: "pack_b/dragon_bust.stl",
        format: "stl",
        sizeBytes: 5_200_000,
      },
      {
        matchStage: 7,
        matchConfidence: 1.0,
        geometryCosineSimilarity: null,
      },
      captureFetch,
    );

    const state = (capturedBody as { state?: Record<string, unknown> } | null)?.state;
    expect(state?.matchStage).toBe(7);
    expect(state?.matchConfidence).toBe(1);
    expect(state?.geometryCosineSimilarity).toBeNull();
  });
  it("rejects read-only trash on the server and leaves the original file and catalog intact", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-ro-"));
    const original = Buffer.from("read-only mesh fixture");
    try {
      await fs.writeFile(path.join(root, "original.stl"), original);
      const { groupId, fileIds } = await seedReview(root, "local_ro");
      const trash = { action: "trash", fileId: fileIds[0] };
      expect((await resolveGroup(groupId, trash, tokenB)).status).toBe(404);
      const refused = await resolveGroup(groupId, trash);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: expect.stringContaining("Read-only") });
      const alias = await seedReview(root, "local_rw", orgBId);
      expect((await resolveGroup(alias.groupId, { action: "trash", fileId: alias.fileIds[0] }, tokenB)).status).toBe(403);
      expect(await fs.readdir(root)).toEqual(["original.stl"]);
      expect(await fs.readFile(path.join(root, "original.stl"))).toEqual(original);
      const [file] = await withOrgTx(orgAId, tx => tx.select().from(fileEntries).where(eq(fileEntries.id, fileIds[0]!)));
      expect(file).toMatchObject({ isHidden: false, trashState: null });
      expect((await resolveGroup(groupId, { action: "hide", fileId: fileIds[0] })).status).toBe(200);
      expect(await fs.readFile(path.join(root, "original.stl"))).toEqual(original);
      const list = await app.request("/api/v1/files?q=original.stl", { headers: { "X-API-Key": tokenA } });
      const catalog = await list.json() as { items: { id: string }[] };
      expect(catalog.items.map(f => f.id)).not.toContain(fileIds[0]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("moves writable files into recoverable trash and retries restore without overwriting a replacement", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-rw-"));
    const original = path.join(root, "original.stl");
    try {
      await fs.writeFile(original, "mesh");
      const { groupId, fileIds } = await seedReview(root, "local_rw");
      const fileId = fileIds[0]!;
      expect((await resolveGroup(groupId, { action: "trash", fileId })).status).toBe(200);
      await expect(fs.stat(original)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fs.readFile(path.join(root, ".enmesh-trash", fileId), "utf8")).toBe("mesh");
      const bytes = await app.request(`/api/v1/files/${fileId}/download`, { headers: { "X-API-Key": tokenA } });
      expect(bytes.status).toBe(404);
      const foreignTrash = await app.request("/api/v1/duplicates/trash", { headers: { "X-API-Key": tokenB } });
      expect(await foreignTrash.json()).toEqual({ items: [] });
      const request = (op: string) => app.request(`/api/v1/duplicates/trash/${fileId}/${op}`,
        { method: "POST", headers: { "X-API-Key": tokenA } });
      await fs.writeFile(original, "replacement");
      expect((await request("restore")).status).toBe(409);
      expect(await fs.readFile(original, "utf8")).toBe("replacement");
      await fs.unlink(original);
      expect((await request("retry")).status).toBe(200);
      expect(await fs.readFile(original, "utf8")).toBe("mesh");
      const [file] = await withOrgTx(orgAId, tx => tx.select().from(fileEntries).where(eq(fileEntries.id, fileId)));
      expect(file).toMatchObject({ isHidden: false, trashState: null });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("resolves only the reviewed group membership and creates one set on concurrent requests", async () => {
    const { groupId, fileIds } = await seedReview("/unused", "local_ro");
    expect((await resolveGroup(groupId, { action: "merge", name: "Test", memberIds: [fileIds[0], crypto.randomUUID()] })).status).toBe(409);
    const merge = { action: "merge", name: "Test", memberIds: fileIds };
    const responses = await Promise.all([resolveGroup(groupId, merge), resolveGroup(groupId, merge)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const rows = await withOrgTx(orgAId, tx => tx.select().from(modelSetItems).where(inArray(modelSetItems.fileEntryId, fileIds)));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.modelSetId).toBe(rows[1]!.modelSetId);
    const second = await seedReview("/unused", "local_ro");
    expect((await resolveGroup(second.groupId, { action: "keep_both", memberIds: second.fileIds })).status).toBe(200);
  });

  it("uses two opted-in previews for a shortlisted pair and leaves the group unchanged", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-match-previews-"));
    const previous = { derivativesDir: config.derivativesDir, typesafe: { ...config.typesafe } };
    config.derivativesDir = root;
    Object.assign(config.typesafe, { apiKey: "fixture-key", baseUrl: "https://api.typesafe.ai" });
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const c = crypto.randomUUID();
    const groupId = crypto.randomUUID();
    const key = (id: string, ext: string) => `thumbnails/${orgAId}/${id}.${ext}`;
    const toggle = (aiThumbnailMatchingEnabled: boolean, aiEnabled = true) => withOrgTx(orgAId, tx => {
      const settingsJson = { aiEnabled, aiThumbnailMatchingEnabled };
      return tx.insert(workspaceSettings).values({ orgId: orgAId, settingsJson })
        .onConflictDoUpdate({ target: workspaceSettings.orgId, set: { settingsJson } });
    });
    const assess = (pair: string[], token = tokenA) => app.request(`/api/v1/duplicates/${groupId}/thumbnail-match`, {
      method: "POST", headers: { "X-API-Key": token, "Content-Type": "application/json" },
      body: JSON.stringify(pair),
    });
    const answer = (score: number, support = 0.02) => ({
      answers: {
        relationship: { type: "score", score, confidence: 0.85 },
        same_base_model: { type: "noul", noul: 0.97 },
        support_variant: { type: "noul", noul: support },
        visible_design_difference: { type: "noul", noul: 0.04 },
      },
    });
    const mock = vi.fn<FetchLike>(async (url, init) => {
      expect(url).toBe("https://api.typesafe.ai/v1/systemone");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("TypeSafe-Danger-Zone-Images")).toBe("true");
      const body = JSON.parse(String(init?.body)) as SystemOneRequestBody;
      expect(body.questions.relationship).toMatchObject({ type: "score", criteria: [expect.any(String), expect.any(String), expect.any(String)] });
      expect(Object.keys(body.questions)).toHaveLength(4);
      const refs = [String(body.state.preview_a), String(body.state.preview_b)];
      expect(Object.keys(body.assets!)).toEqual(refs);
      expect(JSON.stringify(body.state)).not.toContain("private");
      const images = Object.values(body.assets!);
      for (const source of images) {
        const bytes = Buffer.from(source.data_base64, "base64");
        expect(await sharp(bytes).metadata()).toMatchObject({ format: "jpeg", width: 512, height: 512 });
      }
      expect(images[0]!.data_base64).not.toBe(images[1]!.data_base64);
      return Response.json(answer(1.85));
    });
    vi.stubGlobal("fetch", mock);
    try {
      const dir = path.join(root, "thumbnails", orgAId);
      await fs.mkdir(dir, { recursive: true });
      await sharp({ create: { width: 300, height: 300, channels: 3, background: "#ff0000" } }).png().toFile(path.join(root, key(a, "png")));
      await sharp({ create: { width: 300, height: 300, channels: 3, background: "#00ff00" } }).webp().toFile(path.join(root, key(b, "webp")));
      await withOrgTx(orgAId, async tx => {
        const [source] = await tx.insert(storageSources).values({ orgId: orgAId, name: "Thumbnail fixture", kind: "local_ro", configJson: { rootPath: "/unused" } }).returning();
        await tx.insert(fileEntries).values([a, b, c].map((id, index) => ({
          id, orgId: orgAId, storageSourceId: source!.id, filename: `private-${index}.stl`, relativePath: `private/${index}.stl`,
          category: "mesh", format: "stl", sha256: `fixture-${index}`, thumbnailKey: key(id, index === 1 ? "webp" : "png"),
        })));
        await tx.insert(geometryFingerprints).values([a, b, c].map((fileEntryId, i) => ({
          orgId: orgAId, fileEntryId, shapeVector: makeUnitVector(i === 2 ? 80 : 40),
        })));
        await tx.insert(duplicateGroups).values({ id: groupId, orgId: orgAId, matchStage: 5, confidence: 1 });
        await tx.insert(duplicateGroupItems).values([a, b, c].map(fileEntryId => ({ groupId, fileEntryId })));
      });
      await toggle(false);
      expect((await assess([a, b])).status).toBe(403);
      await toggle(true, false);
      expect((await assess([a, b])).status).toBe(403);
      await toggle(true);
      await withOrgTx(orgBId, tx => tx.insert(workspaceSettings).values({
        orgId: orgBId, settingsJson: { aiEnabled: true, aiThumbnailMatchingEnabled: true },
      }));
      expect((await assess([a, b], tokenB)).status).toBe(409);
      expect((await assess([a, a])).status).toBe(400);
      expect((await assess([a, c])).status).toBe(409);
      expect(mock).not.toHaveBeenCalled();
      const valid = await assess([b, a]);
      expect(valid.status).toBe(200);
      expect(await valid.json()).toMatchObject({
        status: "matched", recommendation: "possible_match", pair: [b, a],
        evidence: { matchStage: 5, cosineSimilarity: expect.closeTo(1) },
      });
      expect(mock).toHaveBeenCalledTimes(1);
      mock.mockResolvedValueOnce(Response.json(answer(1.6, 0.9)));
      expect(await (await assess([a, b])).json()).toMatchObject({ pair: [a, b], recommendation: "manual_review" });
      mock.mockResolvedValueOnce(Response.json(answer(0.2)));
      expect(await (await assess([a, b])).json()).toMatchObject({ recommendation: "separate" });
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await (await assess([a, b])).json()).toMatchObject({ status: "unavailable", reason: "provider_unavailable" });
      mock.mockResolvedValueOnce(Response.json(answer(4)));
      expect(await (await assess([a, b])).json()).toMatchObject({ status: "unavailable", reason: "provider_unavailable" });
      mock.mockImplementationOnce(async () => {
        await toggle(false);
        return Response.json(answer(1.9));
      });
      expect((await assess([a, b])).status).toBe(409);
      await toggle(true);
      await fs.unlink(path.join(root, key(b, "webp")));
      await fs.symlink(path.join(root, key(a, "png")), path.join(root, key(b, "webp")));
      expect(await (await assess([a, b])).json()).toMatchObject({ status: "unavailable", reason: "preview_unavailable" });
      expect(mock).toHaveBeenCalledTimes(6);
      expect((await resolveGroup(groupId, { action: "merge", name: "Pair only", memberIds: [a, b] })).status).toBe(409);
      expect((await resolveGroup(groupId, { action: "trash", fileId: b })).status).toBe(403);
      const remaining = await withOrgTx(orgAId, tx => tx.select().from(duplicateGroups).where(eq(duplicateGroups.id, groupId)));
      expect(remaining).toMatchObject([{ resolutionStatus: "open" }]);
    } finally {
      vi.unstubAllGlobals();
      config.derivativesDir = previous.derivativesDir;
      Object.assign(config.typesafe, previous.typesafe);
      await withOrgTx(orgAId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId)));
      await withOrgTx(orgBId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgBId)));
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("requires workspace AI consent before sending duplicate metadata", async () => {
    const { orgId, token } = await createWorkspace("triage");
    const { groupId } = await seedReview("/tmp/triage-fixture", "local_ro", orgId);
    const triage = () => app.request(`/api/v1/duplicates/${groupId}/triage`, {
      method: "POST", headers: { "X-API-Key": token },
    });
    const previous = { ...config.typesafe };
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 503 }));
    try {
      Object.assign(config.typesafe, { apiKey: "fixture", baseUrl: "https://fixture.invalid" });
      for (const aiEnabled of [undefined, true, false]) {
        if (aiEnabled !== undefined) {
          await withOrgTx(orgId, tx => tx.insert(workspaceSettings).values({ orgId, settingsJson: { aiEnabled } })
            .onConflictDoUpdate({ target: workspaceSettings.orgId, set: { settingsJson: { aiEnabled } } }));
        }
        provider.mockClear();
        const response = await triage();
        expect(provider).toHaveBeenCalledTimes(aiEnabled ? 1 : 0);
        expect(response.status).toBe(aiEnabled ? 502 : 403);
      }
    } finally {
      provider.mockRestore();
      Object.assign(config.typesafe, previous);
    }
  });

  function resolveGroup(groupId: string, input: object, token = tokenA) {
    return app.request(`/api/v1/duplicates/${groupId}/resolve`, {
      method: "POST", headers: { "X-API-Key": token, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async function seedReview(rootPath: string, kind: "local_ro" | "local_rw", orgId = orgAId) {
    return withOrgTx(orgId, async tx => {
      const [source] = await tx.insert(storageSources).values({ orgId, name: "Review", kind, configJson: {rootPath} }).returning();
      const files = await tx.insert(fileEntries).values(["original.stl", "other.stl"].map(filename => ({
        orgId, storageSourceId: source!.id, filename, relativePath: filename, format: "stl", category: "mesh",
      }))).returning();
      const [group] = await tx.insert(duplicateGroups).values({orgId, matchStage: 1, confidence: 1, resolutionStatus: "auto_grouped"}).returning();
      await tx.insert(duplicateGroupItems).values(files.map(file => ({ groupId: group!.id, fileEntryId: file.id })));
      return {groupId: group!.id, fileIds: files.map(f => f.id)};
    });
  }

});
