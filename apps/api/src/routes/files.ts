import { visibleFile, availableBytes } from "./file-visibility.js";
import crypto from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  CreateSlicerTokenSchema,
  PrepareProjectSchema,
  ProjectSlicerSchema,
  type PreparedProject,
  SearchQueryASTSchema,
  PrintbuddyHandoffRequestSchema,
  UsageRightsStatusSchema,
  buildSlicerUri,
  inferUsageRights,
  isGcodeFile,
  isCommercialAllowed,
  parseSearchQuery,
  slicerPrefers3mf,
} from "@enmesh/shared";
import { z } from "zod";
import {
  RERANK_SHORTLIST_LIMIT,
  TypeSafeApiError,
  rerankFileCandidates,
} from "../ai/typesafe.js";
import { loadSearchSettings, searchEmbeddingProvider } from "../ai/search-embeddings.js";
import {
  hasRequiredScopes,
  requireAuth,
  type AppVariables,
} from "../auth/middleware.js";
import { config } from "../config.js";
import {
  collections,
  printventoryRecords,
  fileEntries,
  integrationConnections,
  slicerDownloadTokens,
  storageSources,
  withOrgTx,
} from "../db/index.js";
import {
  PrintbuddyAmbiguousUploadError,
  PrintbuddyError,
  PrintbuddyPendingError,
  PrintbuddyRejectedError,
  handoffFileToPrintbuddy,
} from "../integrations/printbuddy.js";
import {
  collectStreamToBuffer,
  createDerivativesDriver,
  createStorageDriver,
  openArchiveMemberFromBuffer,
} from "../storage/index.js";
import { prepareProject, ProjectError } from "../storage/slicer-project.js";
import { MAX_STL_BYTES, StlConversionError, convertStlTo3mf } from "../storage/stl-to-3mf.js";
import { resolvePublicOrigin } from "./ingest-helpers.js";

import { licenseDocuments, licenseRoutes } from "./license-review.js";
import { screenshotRoutes } from "./viewer-screenshots.js";
import { bulkFileRoutes } from "./bulk-files.js";
import { catalogCaptionText, catalogLexicalSearch, catalogSearchConditions, catalogSearchRank } from "./catalog-search.js";
import { embedSearchQuery, findHybridPage } from "./hybrid-search.js";

const UuidSchema = z.string().uuid();
const FilePageSchema = z.object({
  limit: z.coerce.number().int().min(0).default(100).transform((limit) => Math.min(limit, 250)),
  offset: z.coerce.number().int().default(0).transform((offset) => Math.max(offset, 0)),
});

function signSlicerToken(
  orgId: string,
  fileEntryId: string,
  requestedFormat: string | null,
  nonce: string,
): string {
  return crypto
    .createHmac("sha256", config.betterAuthSecret)
    .update(`${orgId}:${fileEntryId}:${requestedFormat ?? ""}:${nonce}`)
    .digest("base64url");
}

function parseAndVerifySlicerToken(
  rawToken: string,
  fileEntryId: string,
): { orgId: string; requestedFormat: string | null } | null {
  const parts = rawToken.split(".");
  if (parts.length !== 4 || !parts[0] || !parts[1] || !parts[2] || !parts[3]) {
    return null;
  }
  const [orgId, formatCode, nonce, providedSig] = parts;
  if (!UuidSchema.safeParse(orgId).success) {
    return null;
  }
  const project = /^p1-(orcaslicer|bambustudio|prusaslicer)-(?:[1-9][0-9]{0,9}-)?[a-f0-9]{64}-[a-f0-9]{64}$/.test(formatCode);
  if (!project && formatCode !== "3mf" && formatCode !== "orig") {
    return null;
  }
  const requestedFormat = formatCode === "orig" ? null : formatCode;
  const expectedSig = signSlicerToken(orgId, fileEntryId, requestedFormat, nonce);
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return { orgId, requestedFormat };
}

function replaceExtension(filename: string, nextExt: string): string {
  const base = path.basename(filename);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem}${nextExt}`;
}

export const filePublicDownloadRoutes = new Hono();

/**
 * Signed single-use download route for desktop slicers (Issue #35).
 * Mounted above wildcard `/api/v1` auth middleware so desktop slicers can fetch
 * without session cookies. Streams raw files or single ZIP archive members
 * without disk extraction, and optionally wraps STL inputs into 3MF (`?format=3mf`).
 */
filePublicDownloadRoutes.get("/:id/dl/:token/:filename", async (c) => {
  const fileId = c.req.param("id");
  const rawToken = c.req.param("token");
  const urlFilename = c.req.param("filename") ?? "model";

  if (!UuidSchema.safeParse(fileId).success || !rawToken) {
    return c.json({ error: "Invalid or expired download link" }, 404);
  }

  const verified = parseAndVerifySlicerToken(rawToken, fileId);
  if (!verified) {
    return c.json({ error: "Invalid or expired download link" }, 404);
  }

  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const isHead = c.req.method === "HEAD";
  const resolved = await withOrgTx(verified.orgId, async (tx) => {
    const now = new Date();
    const tokenRow = isHead
      ? (
          await tx
            .select()
            .from(slicerDownloadTokens)
            .where(
              and(
                eq(slicerDownloadTokens.tokenHash, tokenHash),
                eq(slicerDownloadTokens.orgId, verified.orgId),
                eq(slicerDownloadTokens.fileEntryId, fileId),
                isNull(slicerDownloadTokens.consumedAt),
                gt(slicerDownloadTokens.expiresAt, now),
              ),
            )
            .limit(1)
        )[0]
      : (
          await tx
            .update(slicerDownloadTokens)
            .set({ consumedAt: now })
            .where(
              and(
                eq(slicerDownloadTokens.tokenHash, tokenHash),
                eq(slicerDownloadTokens.orgId, verified.orgId),
                eq(slicerDownloadTokens.fileEntryId, fileId),
                isNull(slicerDownloadTokens.consumedAt),
                gt(slicerDownloadTokens.expiresAt, now),
              ),
            )
            .returning()
        )[0];

    if (!tokenRow || tokenRow.requestedFormat !== verified.requestedFormat) return null;

    const [entry] = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.id, fileId), eq(fileEntries.orgId, verified.orgId), availableBytes()))
      .limit(1);
    if (!entry) return null;

    const [source] = await tx
      .select()
      .from(storageSources)
      .where(
        and(
          eq(storageSources.id, entry.storageSourceId),
          eq(storageSources.orgId, verified.orgId),
        ),
      )
      .limit(1);
    if (!source) return null;

    return { tokenRow, entry, source };
  });

  if (!resolved) {
    return c.json({ error: "Invalid or expired download link" }, 404);
  }

  const { tokenRow, entry, source } = resolved;
  const project = verified.requestedFormat?.startsWith("p1-") ? verified.requestedFormat : null;
  const queryFormat = c.req.query("format")?.toLowerCase();
  const wants3mf =
    (tokenRow.requestedFormat === "3mf" || queryFormat === "3mf") && entry.format === "stl";
  const safeName = path
    .basename(wants3mf ? replaceExtension(entry.filename, ".3mf") : urlFilename || entry.filename)
    .replace(/[^\w.\- ()+]/g, "_");

  if (isHead) {
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": wants3mf || project ? "model/3mf" : "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(safeName)}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const driver = createStorageDriver(source);
  try {
    if (project) {
      if (entry.format !== "3mf" || isGcodeFile(entry) || entry.category === "archive") {
        return c.json({ error: "The project changed. Prepare it again." }, 409);
      }
      const parts = project.split("-");
      const target = ProjectSlicerSchema.parse(parts[1]);
      const plateId = parts.length === 5 ? Number(parts[2]) : undefined;
      const { bytes } = await prepareProject(driver, entry, target, project, plateId);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "Content-Type": "model/3mf",
          "Content-Length": String(bytes.length),
          "Content-Disposition": 'attachment; filename="' + safeName + '"',
          "Cache-Control": "no-store",
        },
      });
    }
    let nodeStream: Readable;
    if (entry.parentArchiveId && entry.innerPath) {
      const archiveBytes = await driver.readBytes(entry.relativePath);
      nodeStream = await openArchiveMemberFromBuffer(
        entry.relativePath,
        archiveBytes,
        entry.innerPath,
      );
    } else {
      nodeStream = await driver.readStream(entry.relativePath);
    }

    if (wants3mf) {
      const stlBytes = await collectStreamToBuffer(nodeStream, MAX_STL_BYTES);
      const modelStem = replaceExtension(entry.filename, "");
      const threemfBytes = convertStlTo3mf(stlBytes, modelStem);
      return new Response(new Uint8Array(threemfBytes), {
        status: 200,
        headers: {
          "Content-Type": "model/3mf",
          "Content-Length": String(threemfBytes.length),
          "Content-Disposition": `attachment; filename="${encodeURIComponent(safeName)}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    const contentType =
      entry.format === "3mf"
        ? "model/3mf"
        : entry.format === "stl"
          ? "model/stl"
          : "application/octet-stream";

    return new Response(webStream, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${encodeURIComponent(safeName)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ProjectError) return c.json({ error: err.message }, err.status);
    if (err instanceof StlConversionError) {
      return c.json({ error: err.message }, 422);
    }
    return c.json({ error: "Failed to read file bytes", details: (err as Error).message }, 404);
  }
});

export const fileRoutes = new Hono<{ Variables: AppVariables }>();

fileRoutes.use("*", requireAuth);

fileRoutes.get("/:id/gcode-preview", async (c) => {
  const { orgId } = c.get("principal");
  const id = UuidSchema.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid file ID." }, 400);
  const [file] = await withOrgTx(orgId, (tx) => tx.select().from(fileEntries).where(and(
    eq(fileEntries.orgId, orgId), eq(fileEntries.id, id.data), availableBytes(),
  )));
  if (!file || !isGcodeFile(file) || !file.sha256 || !/^[a-f0-9]{64}$/.test(file.sha256)
    || file.extractedMetaJson.gcode?.sha256 !== file.sha256 || c.req.query("sha256") !== file.sha256) {
    return c.json({ error: "Preview unavailable." }, 404);
  }
  try {
    const bytes = await createDerivativesDriver().readBytes(`toolpaths/${orgId}/${file.id}-${file.sha256}.json`);
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return c.json({ error: "Preview unavailable." }, 404);
  }
});
fileRoutes.route("/", bulkFileRoutes);
fileRoutes.route("/", screenshotRoutes);
fileRoutes.route("/", licenseRoutes);

/**
 * Browse & search virtual file entries with catalog search syntax:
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
  const page = FilePageSchema.safeParse({ limit: c.req.query("limit"), offset: c.req.query("offset") });
  if (!page.success) return c.json({ error: "Invalid pagination." }, 400);
  const { limit, offset } = page.data;

  const collectionId = c.req.query("collectionId");
  if (collectionId && !UuidSchema.safeParse(collectionId).success) {
    return c.json({ error: "Invalid collection ID." }, 400);
  }
  const collectionAst = collectionId ? await withOrgTx(orgId, async (tx) => {
    const [row] = await tx.select({ filter: collections.filterAstJson }).from(collections)
      .where(and(eq(collections.id, collectionId), eq(collections.orgId, orgId), eq(collections.isSmart, true)));
    return row ? SearchQueryASTSchema.safeParse(row.filter ?? parseSearchQuery("")) : null;
  }) : undefined;
  if (collectionId && !collectionAst?.success) return c.json({ error: "Smart Collection not found." }, 404);
  const ast = parseSearchQuery(q);
  const rankByRelevance = sort === "relevance" && ast.terms.length > 0;
  const saved = collectionAst?.data;
  const hasSearchTerms = [ast, saved].some(query => query?.terms.length || query?.excludedTerms.length);
  const settings = hasSearchTerms ? await loadSearchSettings(orgId) : undefined;
  const caption = catalogCaptionText(settings);
  const conditions = [eq(fileEntries.orgId, orgId), visibleFile()];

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

  conditions.push(...catalogSearchConditions(rankByRelevance ? { ...ast, terms: [] } : ast, orgId, rightsParam,
    licenseParam ?? (commercialOnly ? "commercial" : null), caption));
  if (saved) {
    conditions.push(...catalogSearchConditions(saved, orgId, undefined, undefined, caption));
    if (saved.inArchive !== null) {
      conditions.push(saved.inArchive ? isNotNull(fileEntries.parentArchiveId) : isNull(fileEntries.parentArchiveId));
    }
  }

  const orderByClause =
    sort === "name_asc"
      ? asc(fileEntries.filename)
      : sort === "size_desc"
        ? desc(fileEntries.sizeBytes)
        : sort === "format"
          ? asc(fileEntries.format)
          : desc(fileEntries.createdAt);

  const lexical = rankByRelevance ? catalogLexicalSearch(ast.terms, caption) : undefined;
  const filters = and(...conditions);
  const lexicalWhere = and(filters, lexical?.match);
  const orderBy = rankByRelevance
    ? [desc(catalogSearchRank(ast.terms)), ...(lexical?.rank ? [desc(lexical.rank)] : []), orderByClause, asc(fileEntries.id)]
    : [orderByClause, asc(fileEntries.id)];
  const provider = lexical?.rank && ast.terms.every(term => !/\s/.test(term)) ? await searchEmbeddingProvider(orgId, settings) : undefined;
  const embedding = provider ? await embedSearchQuery(orgId, provider, ast.terms.join(" ")) : undefined;
  // Pages that overlap the shortlist need its full order and any requested tail rows.
  const useRerank = rankByRelevance && settings?.aiEnabled && config.typesafe.rerankEnabled &&
    offset < RERANK_SHORTLIST_LIMIT && limit > 0;
  const queryLimit = useRerank ? Math.max(RERANK_SHORTLIST_LIMIT, offset + limit) : limit;
  const queryOffset = useRerank ? 0 : offset;

  const result = await withOrgTx(orgId, async (tx) => {
    const hybrid = embedding && await findHybridPage(tx, {
      filters, lexicalWhere, lexicalOrder: orderBy, embedding, limit: queryLimit, offset: queryOffset,
    });
    let items: (typeof fileEntries.$inferSelect)[];
    let total: number;
    if (hybrid) {
      const rows = hybrid.ids.length ? await tx.select().from(fileEntries)
        .where(and(eq(fileEntries.orgId, orgId), inArray(fileEntries.id, hybrid.ids))) : [];
      const byId = new Map(rows.map(row => [row.id, row]));
      items = hybrid.ids.map(id => byId.get(id)!);
      total = hybrid.total;
    } else {
      items = await tx.select().from(fileEntries).where(lexicalWhere)
        .orderBy(...orderBy).limit(queryLimit).offset(queryOffset);
      const [countRow] = await tx.select({ total: sql<number>`count(*)::int` })
        .from(fileEntries).where(lexicalWhere);
      total = countRow?.total ?? 0;
    }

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
            visibleFile(),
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

    return { items: enriched, total, semantic: Boolean(hybrid && hybrid.semantic) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const start = offset - queryOffset;
  let items = result.items;
  let reranked = false;
  if (useRerank && items.length > 1 && start < items.length) {
    try {
      const ranked = await rerankFileCandidates(config.typesafe, ast.terms, items);
      items = [...ranked.items, ...items.slice(RERANK_SHORTLIST_LIMIT)];
      reranked = true;
    } catch (err) {
      if (!(err instanceof TypeSafeApiError)) throw err;
      // Preserve the database order on transport, timeout, and invalid response errors.
    }
  }

  return c.json({
    items: items.slice(start, start + limit),
    total: result.total,
    limit,
    offset,
    queryAst: ast,
    ...(sort === "relevance" ? { reranked, semantic: result.semantic } : {}),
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
            .where(and(eq(fileEntries.parentArchiveId, entry.id), eq(fileEntries.orgId, orgId), visibleFile()))
            .orderBy(fileEntries.innerPath)
        : [];

    const [imported] = await tx.select({ record: printventoryRecords.record }).from(printventoryRecords)
      .where(and(eq(printventoryRecords.orgId, orgId), eq(printventoryRecords.fileId, entry.id)));
    return { entry, children, printventory: imported?.record, licenseDocuments: await licenseDocuments(tx, c.get("principal"), entry) };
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
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId), isNull(fileEntries.trashState)))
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
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId), availableBytes()))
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
      // Stream single member on-demand from parent archive (ZIP, TAR/TGZ, 7Z, RAR)
      const archiveBytes = await driver.readBytes(entry.relativePath);
      nodeStream = await openArchiveMemberFromBuffer(
        entry.relativePath,
        archiveBytes,
        entry.innerPath,
      );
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
      .select({ thumbnailKey: fileEntries.thumbnailKey, nasSeenIn: fileEntries.nasSeenIn })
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
        "Cache-Control": entry.nasSeenIn ? "private, no-cache" : "public, max-age=86400",
      },
    });
  } catch {
    return c.json({ error: "Thumbnail file missing on disk" }, 404);
  }
});

/**
 * Serves the worker-generated optimized web `.glb` derivative (for STEP, IGES, FBX)
 * from ENMESH_DERIVATIVES_DIR with strict org-scoped RLS isolation.
 */
fileRoutes.get("/:id/derivative", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  if (!UuidSchema.safeParse(id).success) {
    return c.json({ error: "File entry not found" }, 404);
  }

  const [entry] = await withOrgTx(orgId, (tx) =>
    tx
      .select({
        filename: fileEntries.filename,
        extractedMetaJson: fileEntries.extractedMetaJson,
      })
      .from(fileEntries)
      .where(and(eq(fileEntries.id, id), eq(fileEntries.orgId, orgId)))
      .limit(1),
  );

  const meta = (entry?.extractedMetaJson ?? {}) as Record<string, unknown>;
  const derivativeKey =
    typeof meta.webDerivativeKey === "string" ? meta.webDerivativeKey : null;
  if (!derivativeKey || !derivativeKey.startsWith(`derivatives/${orgId}/`)) {
    return c.json({ error: "Web 3D derivative not ready" }, 404);
  }

  try {
    const derivatives = createDerivativesDriver();
    const bytes = await derivatives.readBytes(derivativeKey);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "model/gltf-binary",
        "Content-Disposition": `inline; filename="${encodeURIComponent(path.basename(derivativeKey))}"`,
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch {
    return c.json({ error: "Web 3D derivative file missing on disk" }, 404);
  }
});

// A desktop protocol can consume its link even if the browser cannot tell whether the
// application opened. Give the download fallback a separate, single-use capability.
fileRoutes.post("/:id/prepare-3mf", async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod === "api_key" && !hasRequiredScopes(principal, ["read"])) {
    return c.json({ error: "A read key is required." }, 403);
  }
  const { orgId, userId } = principal;
  const id = UuidSchema.safeParse(c.req.param("id"));
  const input = PrepareProjectSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Choose a 3MF file and slicer." }, 400);
  const { slicer: target, plateId } = input.data;
  const [row] = await withOrgTx(orgId, (tx) =>
    tx.select({ entry: fileEntries, source: storageSources }).from(fileEntries)
      .innerJoin(storageSources, and(eq(storageSources.orgId, orgId), eq(storageSources.id, fileEntries.storageSourceId)))
      .where(and(eq(fileEntries.id, id.data), eq(fileEntries.orgId, orgId), availableBytes())).limit(1));
  if (!row) return c.json({ error: "File entry not found" }, 404);
  const { entry, source } = row;
  if (entry.format !== "3mf" || entry.category === "archive" || isGcodeFile(entry)) {
    return c.json({ error: "Choose a model 3MF before slicing." }, 422);
  }
  try {
    const { bytes, report, format, cached } = await prepareProject(createStorageDriver(source), entry, target, undefined, plateId);
    const suffix = plateId ? `-plate-${plateId}-${target}.3mf` : `-${target}.3mf`;
    const filename = (report.original ? path.basename(entry.filename) : replaceExtension(entry.filename, suffix))
      .replace(/[^\w.\- ()+]/g, "_");
    const expiresAt = new Date(Date.now() + 300_000);
    const links = [0, 1].map(() => {
      const nonce = crypto.randomBytes(24).toString("base64url");
      const token = [orgId, format, nonce, signSlicerToken(orgId, entry.id, format, nonce)].join(".");
      return {
        path: "/api/v1/files/" + entry.id + "/dl/" + token + "/" + encodeURIComponent(filename),
        tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
      };
    });
    await withOrgTx(orgId, (tx) => tx.insert(slicerDownloadTokens).values(links.map(({ tokenHash }) => ({
      orgId, userId, fileEntryId: entry.id, tokenHash, requestedFormat: format, expiresAt,
    }))));
    c.header("Cache-Control", "no-store");
    return c.json({
      target, filename, cached, report, sizeBytes: bytes.length, expiresAt: expiresAt.toISOString(),
      downloadPath: links[0]!.path, slicerUri: buildSlicerUri(target, resolvePublicOrigin(c) + links[1]!.path),
    } satisfies PreparedProject, 201);
  } catch (error) {
    if (error instanceof ProjectError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

/**
 * Mints a short-lived, single-use signed download URL scoped to `(org_id, file_id)`
 * so desktop slicers (`orcaslicer://`, `bambustudio://`, `prusaslicer://`, `cura://`)
 * can fetch files without session cookies.
 */
fileRoutes.post("/:id/slicer-token", async (c) => {
  const { orgId, userId } = c.get("principal");
  const fileId = c.req.param("id");
  if (!UuidSchema.safeParse(fileId).success) {
    return c.json({ error: "File entry not found" }, 404);
  }

  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = CreateSlicerTokenSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return c.json({ error: "Invalid slicer token request", details: parsed.error.flatten() }, 400);
  }
  const input = parsed.data;

  const entry = await withOrgTx(orgId, async (tx) => {
    const [row] = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.id, fileId), eq(fileEntries.orgId, orgId), availableBytes()))
      .limit(1);
    return row ?? null;
  });

  if (!entry) {
    return c.json({ error: "File entry not found" }, 404);
  }
  if (entry.category === "archive") {
    return c.json({ error: "Open an individual model entry inside the archive" }, 400);
  }

  const outputFormat: "original" | "3mf" =
    input.format === "3mf" ||
    (!input.format && input.slicer && slicerPrefers3mf(input.slicer, entry.format))
      ? "3mf"
      : "original";

  const requestedFormatDb = outputFormat === "3mf" ? "3mf" : null;
  const formatCode = requestedFormatDb ?? "orig";
  const nonce = crypto.randomBytes(24).toString("base64url");
  const signature = signSlicerToken(orgId, entry.id, requestedFormatDb, nonce);
  const rawToken = `${orgId}.${formatCode}.${nonce}.${signature}`;
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);

  await withOrgTx(orgId, (tx) =>
    tx.insert(slicerDownloadTokens).values({
      orgId,
      fileEntryId: entry.id,
      userId,
      tokenHash,
      requestedFormat: requestedFormatDb,
      expiresAt,
    }),
  );

  const wrapAs3mf = outputFormat === "3mf" && entry.format === "stl";
  const downloadFilename = (wrapAs3mf ? replaceExtension(entry.filename, ".3mf") : path.basename(entry.filename))
    .replace(/[^\w.\- ()+]/g, "_");
  const downloadPath = `/api/v1/files/${entry.id}/dl/${rawToken}/${encodeURIComponent(downloadFilename)}${wrapAs3mf ? "?format=3mf" : ""}`;
  const downloadUrl = `${resolvePublicOrigin(c)}${downloadPath}`;
  const slicerUri = input.slicer ? buildSlicerUri(input.slicer, downloadUrl) : null;

  return c.json(
    {
      token: rawToken,
      expiresAt: expiresAt.toISOString(),
      downloadPath,
      downloadUrl,
      filename: downloadFilename,
      format: outputFormat,
      slicerUri,
    },
    201,
  );
});

/**
 * Verified Enmesh Hub -> Printbuddy push handoff (Issue #36).
 * Enforces HTTPS or loopback origin, disables redirects, verifies SHA-256 readback,
 * reconciles on retries, and optionally queues `.gcode`/`.gcode.3mf`/`.bgcode` files.
 */
fileRoutes.post("/:id/handoff/printbuddy", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write"], "any")) {
    return c.json({ error: "API key requires 'write' scope" }, 403);
  }

  const fileId = c.req.param("id");
  if (!UuidSchema.safeParse(fileId).success) {
    return c.json({ error: "File entry not found" }, 404);
  }

  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = PrintbuddyHandoffRequestSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return c.json({ error: "Invalid Printbuddy handoff payload", details: parsed.error.flatten() }, 400);
  }
  const input = parsed.data;
  const { orgId } = principal;

  const resolved = await withOrgTx(orgId, async (tx) => {
    const [entry] = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.id, fileId), eq(fileEntries.orgId, orgId), availableBytes()))
      .limit(1);
    if (!entry) return { kind: "missing_file" as const };

    const [source] = await tx
      .select()
      .from(storageSources)
      .where(and(eq(storageSources.id, entry.storageSourceId), eq(storageSources.orgId, orgId)))
      .limit(1);
    if (!source) return { kind: "missing_file" as const };

    const [integration] = input.integrationId
      ? await tx
          .select()
          .from(integrationConnections)
          .where(
            and(
              eq(integrationConnections.id, input.integrationId),
              eq(integrationConnections.orgId, orgId),
              eq(integrationConnections.kind, "printbuddy"),
            ),
          )
          .limit(1)
      : await tx
          .select()
          .from(integrationConnections)
          .where(
            and(
              eq(integrationConnections.orgId, orgId),
              eq(integrationConnections.kind, "printbuddy"),
              eq(integrationConnections.enabled, true),
            ),
          )
          .orderBy(asc(integrationConnections.createdAt))
          .limit(1);

    if (!integration) {
      return { kind: "missing_integration" as const };
    }

    return { kind: "ok" as const, entry, source, integration };
  });

  if (resolved.kind === "missing_file") {
    return c.json({ error: "File entry not found" }, 404);
  }
  if (resolved.kind === "missing_integration") {
    return c.json({ error: "No enabled Printbuddy integration configured for this workspace" }, 404);
  }

  const { entry, source, integration } = resolved;
  if (entry.category === "archive") {
    return c.json({ error: "Select an individual file inside the archive before sending to Printbuddy" }, 400);
  }

  const driver = createStorageDriver(source);
  let bytes: Buffer;
  try {
    if (entry.parentArchiveId && entry.innerPath) {
      const archiveBytes = await driver.readBytes(entry.relativePath);
      const memberStream = await openArchiveMemberFromBuffer(
        entry.relativePath,
        archiveBytes,
        entry.innerPath,
      );
      bytes = await collectStreamToBuffer(memberStream, MAX_STL_BYTES);
    } else {
      bytes = await driver.readBytes(entry.relativePath);
    }
  } catch (err) {
    return c.json({ error: "Failed to read file bytes", details: (err as Error).message }, 404);
  }

  const connCfg = (integration.configJson ?? {}) as Record<string, unknown>;
  const apiKey = typeof connCfg.apiKey === "string" ? connCfg.apiKey : undefined;
  const publicOrigin = typeof connCfg.publicOrigin === "string" ? connCfg.publicOrigin : undefined;
  const defaultFolderId =
    input.folderId ??
    (typeof connCfg.defaultFolderId === "string" && connCfg.defaultFolderId.trim()
      ? connCfg.defaultFolderId.trim()
      : undefined);

  const fileSha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const pendingKey = `${entry.id}:${fileSha256}`;
  const existingPendingMap =
    connCfg.pendingHandoffs && typeof connCfg.pendingHandoffs === "object"
      ? (connCfg.pendingHandoffs as Record<string, unknown>)
      : {};
  const hasPendingAttempt = Boolean(existingPendingMap[pendingKey]);

  const updatePendingFlag = async (pending: boolean) => {
    await withOrgTx(orgId, async (tx) => {
      const [latest] = await tx
        .select({ configJson: integrationConnections.configJson })
        .from(integrationConnections)
        .where(and(eq(integrationConnections.id, integration.id), eq(integrationConnections.orgId, orgId)))
        .limit(1);
      if (!latest) return;
      const latestCfg = { ...(latest.configJson ?? {}) };
      const nextPending =
        latestCfg.pendingHandoffs && typeof latestCfg.pendingHandoffs === "object"
          ? { ...(latestCfg.pendingHandoffs as Record<string, unknown>) }
          : {};
      if (pending) {
        nextPending[pendingKey] = {
          filename: entry.filename,
          createdAt: new Date().toISOString(),
        };
      } else {
        delete nextPending[pendingKey];
      }
      await tx
        .update(integrationConnections)
        .set({ configJson: { ...latestCfg, pendingHandoffs: nextPending } })
        .where(and(eq(integrationConnections.id, integration.id), eq(integrationConnections.orgId, orgId)));
    });
  };

  try {
    const result = await handoffFileToPrintbuddy({
      baseUrl: integration.baseUrl,
      publicOrigin,
      apiKey,
      folderId: defaultFolderId,
      filename: entry.filename,
      bytes,
      addToQueue: input.addToQueue,
      reconcileOnly: input.reconcileOnly || hasPendingAttempt,
    });

    if (hasPendingAttempt) {
      await updatePendingFlag(false);
    }

    return c.json(
      {
        ok: true as const,
        ...result,
        integrationId: integration.id,
        integrationName: integration.name,
      },
      result.reconciled ? 200 : 201,
    );
  } catch (err) {
    if (err instanceof PrintbuddyAmbiguousUploadError) {
      await updatePendingFlag(true);
      return c.json({ error: err.message, pendingReconciliation: true }, 409);
    }
    if (err instanceof PrintbuddyPendingError) {
      return c.json({ error: err.message, pendingReconciliation: true }, 409);
    }
    if (err instanceof PrintbuddyRejectedError) {
      return c.json({ error: err.message }, 422);
    }
    if (err instanceof PrintbuddyError) {
      return c.json({ error: err.message }, 502);
    }
    throw err;
  }
});
