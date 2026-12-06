import { Readable } from "node:stream";
import { Hono } from "hono";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import {
  UsageRightsStatusSchema,
  inferUsageRights,
  isCommercialAllowed,
  parseSearchQuery,
} from "@enmesh/shared";
import { z } from "zod";
import {
  RERANK_SHORTLIST_LIMIT,
  TypeSafeApiError,
  rerankFileCandidates,
} from "../ai/typesafe.js";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { fileEntries, storageSources, withOrgTx } from "../db/index.js";
import {
  createDerivativesDriver,
  createStorageDriver,
  openZipMemberFromBuffer,
} from "../storage/index.js";

export const fileRoutes = new Hono<{ Variables: AppVariables }>();

fileRoutes.use("*", requireAuth);

/**
 * Browse & search virtual file entries with Meshory query syntax:
 *   ?q=gridfinity format:3mf license:commercial -tag:unsupported
 *   ?parentArchiveId=<uuid>  (in-place ZIP archive drill-down)
 *   ?storageSourceId=<uuid>
 *   ?limit=60&offset=0
 */
fileRoutes.get("/", async (c) => {
  const { orgId } = c.get("principal");
  const q = c.req.query("q") ?? "";
  const parentArchiveId = c.req.query("parentArchiveId");
  const storageSourceId = c.req.query("storageSourceId");
  const commercialOnly = c.req.query("commercial") === "true";
  const licenseParam = c.req.query("license");
  const rightsParam = c.req.query("rights");
  const sort = c.req.query("sort") ?? "newest";
  const limit = Math.min(Number(c.req.query("limit") ?? 100), 250);
  const offset = Math.max(Number(c.req.query("offset") ?? 0), 0);

  const ast = parseSearchQuery(q);
  const conditions = [eq(fileEntries.orgId, orgId), eq(fileEntries.isHidden, false)];

  if (parentArchiveId) {
    conditions.push(eq(fileEntries.parentArchiveId, parentArchiveId));
  } else if (ast.inArchive === true) {
    conditions.push(isNotNull(fileEntries.parentArchiveId));
  } else if (ast.inArchive === false) {
    conditions.push(isNull(fileEntries.parentArchiveId));
  }

  if (storageSourceId) {
    conditions.push(eq(fileEntries.storageSourceId, storageSourceId));
  }

  if (ast.formats.length > 0) {
    conditions.push(inArray(fileEntries.format, ast.formats));
  }
  if (ast.excludedFormats.length > 0) {
    conditions.push(notInArray(fileEntries.format, ast.excludedFormats));
  }

  const effectiveRights = rightsParam ?? ast.rightsFilter;
  if (effectiveRights === "commercial_ready") {
    conditions.push(inArray(fileEntries.usageRights, ["owned", "licensed"]));
  } else if (effectiveRights === "restricted") {
    conditions.push(inArray(fileEntries.usageRights, ["personal_only", "third_party_exclusive"]));
  } else if (
    effectiveRights === "owned" ||
    effectiveRights === "licensed" ||
    effectiveRights === "personal_only" ||
    effectiveRights === "third_party_exclusive" ||
    effectiveRights === "unverified"
  ) {
    conditions.push(eq(fileEntries.usageRights, effectiveRights));
  } else {
    const effectiveLicense =
      licenseParam === "commercial" || licenseParam === "non-commercial" || licenseParam === "unknown"
        ? licenseParam
        : commercialOnly
          ? "commercial"
          : ast.licenseFilter;

    if (effectiveLicense === "commercial") {
      conditions.push(inArray(fileEntries.usageRights, ["owned", "licensed"]));
    } else if (effectiveLicense === "non-commercial") {
      conditions.push(inArray(fileEntries.usageRights, ["personal_only", "third_party_exclusive"]));
    } else if (effectiveLicense === "unknown") {
      conditions.push(eq(fileEntries.usageRights, "unverified"));
    }
  }

  if (ast.hasMultiPlate === true) {
    conditions.push(sql`${fileEntries.plateCount} > 1`);
  }

  for (const term of ast.terms) {
    const pattern = `%${term}%`;
    conditions.push(
      or(
        ilike(fileEntries.filename, pattern),
        ilike(fileEntries.relativePath, pattern),
        ilike(fileEntries.innerPath, pattern),
      )!,
    );
  }

  const orderByClause =
    sort === "name_asc"
      ? asc(fileEntries.filename)
      : sort === "size_desc"
        ? desc(fileEntries.sizeBytes)
        : sort === "format"
          ? asc(fileEntries.format)
          : desc(fileEntries.createdAt);

  const useRerank =
    sort === "relevance" && ast.terms.length > 0 && config.typesafe.rerankEnabled;
  const queryLimit = useRerank ? RERANK_SHORTLIST_LIMIT : limit;
  const queryOffset = useRerank ? 0 : offset;

  const result = await withOrgTx(orgId, async (tx) => {
    const items = await tx
      .select()
      .from(fileEntries)
      .where(and(...conditions))
      .orderBy(orderByClause)
      .limit(queryLimit)
      .offset(queryOffset);

    const [countRow] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(fileEntries)
      .where(and(...conditions));

    // Attach up to 4 rendered child thumbnail IDs for archive cards (2x2 contact sheet preview)
    const archiveIds = items.filter((it) => it.category === "archive").map((it) => it.id);
    const previewMap = new Map<string, string[]>();
    if (archiveIds.length > 0) {
      const childThumbs = await tx
        .select({
          id: fileEntries.id,
          parentArchiveId: fileEntries.parentArchiveId,
        })
        .from(fileEntries)
        .where(
          and(
            eq(fileEntries.orgId, orgId),
            inArray(fileEntries.parentArchiveId, archiveIds),
            isNotNull(fileEntries.thumbnailKey),
          ),
        )
        .orderBy(asc(fileEntries.innerPath));

      for (const row of childThumbs) {
        if (!row.parentArchiveId) continue;
        const list = previewMap.get(row.parentArchiveId) ?? [];
        if (list.length < 4) {
          list.push(row.id);
          previewMap.set(row.parentArchiveId, list);
        }
      }
    }

    const enriched = items.map((item) => ({
      ...item,
      archivePreviewIds: item.category === "archive" ? (previewMap.get(item.id) ?? []) : undefined,
    }));

    return { items: enriched, total: countRow?.total ?? 0 };
  });

  if (useRerank && result.items.length > 0) {
    try {
      const reranked = await rerankFileCandidates(config.typesafe, ast.terms, result.items);
      return c.json({
        items: reranked.items.slice(offset, offset + limit),
        total: result.total,
        limit,
        offset,
        queryAst: ast,
        reranked: true,
      });
    } catch (err) {
      if (err instanceof TypeSafeApiError) {
        return c.json({ error: err.message }, 502);
      }
      throw err;
    }
  }

  return c.json({
    items: result.items,
    total: result.total,
    limit,
    offset,
    queryAst: ast,
  });
});

fileRoutes.get("/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");

  const data = await withOrgTx(orgId, async (tx) => {
    const [entry] = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId)))
      .limit(1);

    if (!entry) return null;

    const children =
      entry.category === "archive"
        ? await tx
            .select()
            .from(fileEntries)
            .where(and(eq(fileEntries.parentArchiveId, entry.id), eq(fileEntries.orgId, orgId)))
            .orderBy(fileEntries.innerPath)
        : [];

    return { entry, children };
  });

  if (!data) return c.json({ error: "File entry not found" }, 404);
  return c.json(data);
});

const UpdateFileMetaSchema = z.object({
  licenseSpdx: z.string().max(64).optional(),
  usageRights: UsageRightsStatusSchema.optional(),
  rightsHolder: z.string().max(200).nullable().optional(),
  licenseGrantUrl: z.string().url().nullable().optional().or(z.literal("")),
  licenseExpiresAt: z.string().nullable().optional(),
  commercialPrintsAllowed: z.boolean().nullable().optional(),
  isHidden: z.boolean().optional(),
});

fileRoutes.patch("/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateFileMetaSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid file metadata update", details: parsed.error.flatten() }, 400);
  }

  const input = parsed.data;
  const shouldUpdateRights =
    input.usageRights !== undefined ||
    input.licenseSpdx !== undefined ||
    input.commercialPrintsAllowed !== undefined;
  const resolvedRights = shouldUpdateRights
    ? inferUsageRights(input.usageRights, input.licenseSpdx)
    : undefined;
  const commercial = shouldUpdateRights
    ? isCommercialAllowed(input.commercialPrintsAllowed, input.licenseSpdx, resolvedRights)
    : undefined;

  const [updated] = await withOrgTx(orgId, (tx) =>
    tx
      .update(fileEntries)
      .set({
        ...(input.licenseSpdx !== undefined ? { licenseSpdx: input.licenseSpdx } : {}),
        ...(resolvedRights !== undefined ? { usageRights: resolvedRights } : {}),
        ...(commercial !== undefined ? { commercialPrintsAllowed: commercial } : {}),
        ...(input.rightsHolder !== undefined
          ? { rightsHolder: input.rightsHolder?.trim() || null }
          : {}),
        ...(input.licenseGrantUrl !== undefined
          ? { licenseGrantUrl: input.licenseGrantUrl || null }
          : {}),
        ...(input.licenseExpiresAt !== undefined
          ? {
              licenseExpiresAt: input.licenseExpiresAt ? new Date(input.licenseExpiresAt) : null,
            }
          : {}),
        ...(input.isHidden !== undefined ? { isHidden: input.isHidden } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId)))
      .returning(),
  );

  if (!updated) return c.json({ error: "File entry not found" }, 404);
  return c.json(updated);
});

/**
 * Streams raw file bytes — or extracts a single member on-demand from a parent ZIP archive
 * without ever unpacking the full archive to disk.
 */
fileRoutes.get("/:id/download", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");

  const resolved = await withOrgTx(orgId, async (tx) => {
    const [entry] = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId)))
      .limit(1);
    if (!entry) return null;

    const [source] = await tx
      .select()
      .from(storageSources)
      .where(and(eq(storageSources.id, entry.storageSourceId), eq(storageSources.orgId, orgId)))
      .limit(1);
    if (!source) return null;

    return { entry, source };
  });

  if (!resolved) return c.json({ error: "File entry not found" }, 404);
  const { entry, source } = resolved;
  const driver = createStorageDriver(source);

  try {
    let nodeStream: Readable;
    if (entry.parentArchiveId && entry.innerPath) {
      // Stream single member on-demand from ZIP archive
      const archiveBytes = await driver.readBytes(entry.relativePath);
      nodeStream = await openZipMemberFromBuffer(archiveBytes, entry.innerPath);
    } else {
      nodeStream = await driver.readStream(entry.relativePath);
    }

    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    return new Response(webStream, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `inline; filename="${encodeURIComponent(entry.filename)}"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (err) {
    return c.json({ error: "Failed to read file bytes", details: (err as Error).message }, 404);
  }
});

fileRoutes.get("/:id/thumbnail", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");

  const [entry] = await withOrgTx(orgId, (tx) =>
    tx
      .select({ thumbnailKey: fileEntries.thumbnailKey })
      .from(fileEntries)
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId)))
      .limit(1),
  );

  if (!entry?.thumbnailKey) {
    return c.json({ error: "Thumbnail not ready" }, 404);
  }

  try {
    const derivatives = createDerivativesDriver();
    const bytes = await derivatives.readBytes(entry.thumbnailKey);
    const contentType = entry.thumbnailKey.endsWith(".webp") ? "image/webp" : "image/png";
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return c.json({ error: "Thumbnail file missing on disk" }, 404);
  }
});
