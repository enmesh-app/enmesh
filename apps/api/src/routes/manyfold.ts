import { availableBytes } from "./file-visibility.js";
import crypto from "node:crypto";
import { Hono } from "hono";
import { and, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  ManyfoldCreateModelSchema,
  classifyFileFormat,
  detectFileFormat,
  isCommercialAllowed,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import {
  fileEntries,
  modelSetItems,
  modelSets,
  storageSources,
  tusUploads,
  withOrgTx,
} from "../db/index.js";
import { insertJobRow, publishLiveEvent } from "../jobs/queue.js";
import { ReadOnlyStorageError, createStorageDriver } from "../storage/index.js";
import {
  MAX_MANYFOLD_FILE_BYTES,
  extractUploadIdFromRef,
  findWritableManagedInbox,
  inferArtifactRole,
  parseTusUploadMetadata,
  sanitizeBundleFilename,
  shouldEnqueueGeometryJob,
} from "./ingest-helpers.js";

const MANYFOLD_MEDIA_TYPE = "application/vnd.manyfold.v0+json";
const TUS_TTL_MS = 24 * 60 * 60 * 1000;

export function createManyfoldRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post("/upload", requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["upload", "write"], "all")) {
      return c.json({ error: "API key requires 'upload' and 'write' scopes" }, 403);
    }

    if (c.req.header("tus-resumable") !== "1.0.0") {
      return c.json({ error: "Tus-Resumable: 1.0.0 header is required" }, 412);
    }

    const rawLength = c.req.header("upload-length");
    if (!rawLength || !/^\d+$/.test(rawLength.trim())) {
      return c.json({ error: "Invalid Upload-Length header" }, 400);
    }
    const uploadLength = Number(rawLength.trim());
    if (!Number.isSafeInteger(uploadLength) || uploadLength <= 0) {
      return c.json({ error: "Upload-Length must be a positive integer" }, 400);
    }
    if (uploadLength > MAX_MANYFOLD_FILE_BYTES) {
      return c.json({ error: "Upload exceeds the 32 MiB Manyfold file limit" }, 413);
    }

    const metadata = parseTusUploadMetadata(c.req.header("upload-metadata"));
    const safeFilename = metadata.filename ? sanitizeBundleFilename(metadata.filename) : null;
    if (!safeFilename) {
      return c.json({ error: "Invalid or missing Upload-Metadata filename" }, 400);
    }

    const { orgId, userId } = principal;
    const inboxSource = await withOrgTx(orgId, (tx) => findWritableManagedInbox(tx, orgId));
    if (!inboxSource) {
      return c.json({ error: "No Managed Inbox storage source configured for this workspace" }, 404);
    }

    const driver = createStorageDriver(inboxSource);
    if (driver.isReadOnly) {
      return c.json({ error: new ReadOnlyStorageError().message }, 403);
    }

    const uploadId = crypto.randomBytes(18).toString("base64url");
    const relativePath = `manyfold-staging/${uploadId}/${safeFilename}`;
    const expiresAt = new Date(Date.now() + TUS_TTL_MS);

    await withOrgTx(orgId, (tx) =>
      tx.insert(tusUploads).values({
        id: uploadId,
        orgId,
        userId,
        storageSourceId: inboxSource.id,
        filename: safeFilename,
        relativePath,
        uploadLength,
        uploadOffset: 0,
        expiresAt,
      }),
    );

    return new Response(null, {
      status: 201,
      headers: {
        Location: `/upload/${uploadId}`,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
      },
    });
  });

  app.get("/upload/:id", requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["upload", "write"], "all")) {
      return c.body(null, 403);
    }

    const uploadId = c.req.param("id");
    if (!uploadId) {
      return c.body(null, 404);
    }
    const { orgId } = principal;
    const [row] = await withOrgTx(orgId, (tx) =>
      tx
        .select()
        .from(tusUploads)
        .where(
          and(
            eq(tusUploads.id, uploadId),
            eq(tusUploads.orgId, orgId),
            isNull(tusUploads.consumedAt),
            gt(tusUploads.expiresAt, new Date()),
          ),
        )
        .limit(1),
    );

    if (!row) {
      return c.body(null, 404);
    }

    return new Response(null, {
      status: 200,
      headers: {
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": String(row.uploadOffset),
        "Upload-Length": String(row.uploadLength),
        "Cache-Control": "no-store",
      },
    });
  });

  app.patch("/upload/:id", requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["upload", "write"], "all")) {
      return c.json({ error: "API key requires 'upload' and 'write' scopes" }, 403);
    }

    if (c.req.header("tus-resumable") !== "1.0.0") {
      return c.json({ error: "Tus-Resumable: 1.0.0 header is required" }, 412);
    }

    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    if (!contentType.startsWith("application/offset+octet-stream")) {
      return c.json({ error: "Content-Type must be application/offset+octet-stream" }, 415);
    }

    const rawOffset = c.req.header("upload-offset");
    if (!rawOffset || !/^\d+$/.test(rawOffset.trim())) {
      return c.json({ error: "Invalid Upload-Offset header" }, 400);
    }
    const requestedOffset = Number(rawOffset.trim());

    const uploadId = c.req.param("id");
    if (!uploadId) {
      return c.json({ error: "Missing upload ID" }, 400);
    }
    const { orgId } = principal;
    const found = await withOrgTx(orgId, async (tx) => {
      const [row] = await tx
        .select()
        .from(tusUploads)
        .where(
          and(
            eq(tusUploads.id, uploadId),
            eq(tusUploads.orgId, orgId),
            isNull(tusUploads.consumedAt),
            gt(tusUploads.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (!row) return null;

      const [source] = await tx
        .select()
        .from(storageSources)
        .where(and(eq(storageSources.id, row.storageSourceId), eq(storageSources.orgId, orgId)))
        .limit(1);
      if (!source) return null;

      return { row, source };
    });

    if (!found) {
      return c.json({ error: "Upload session not found or expired" }, 404);
    }

    const driver = createStorageDriver(found.source);
    if (driver.isReadOnly) {
      return c.json({ error: new ReadOnlyStorageError().message }, 403);
    }

    if (requestedOffset !== found.row.uploadOffset) {
      return c.json({ error: "Upload-Offset mismatch" }, 409);
    }

    const chunk = Buffer.from(await c.req.arrayBuffer());
    const newOffset = found.row.uploadOffset + chunk.length;
    if (newOffset > found.row.uploadLength) {
      return c.json({ error: "Uploaded chunk exceeds declared Upload-Length" }, 413);
    }

    let combined = chunk;
    if (found.row.uploadOffset > 0) {
      const existingBytes = await driver.readBytes(found.row.relativePath);
      combined = Buffer.concat([existingBytes, chunk]);
    }

    await driver.writeBytes(found.row.relativePath, combined);

    const isComplete = newOffset === found.row.uploadLength;
    const sha256 = isComplete ? crypto.createHash("sha256").update(combined).digest("hex") : null;

    await withOrgTx(orgId, (tx) =>
      tx
        .update(tusUploads)
        .set({
          uploadOffset: newOffset,
          ...(isComplete ? { sha256, completedAt: new Date() } : {}),
        })
        .where(and(eq(tusUploads.id, uploadId), eq(tusUploads.orgId, orgId))),
    );

    return new Response(null, {
      status: 204,
      headers: {
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": String(newOffset),
      },
    });
  });

  app.post("/models", requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["upload", "write"], "all")) {
      return c.json({ error: "API key requires 'upload' and 'write' scopes" }, 403);
    }

    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    if (!contentType.includes(MANYFOLD_MEDIA_TYPE) && !contentType.includes("application/json")) {
      return c.json({ error: `Expected ${MANYFOLD_MEDIA_TYPE} or application/json` }, 415);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = ManyfoldCreateModelSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid Manyfold model payload", details: parsed.error.flatten() }, 400);
    }

    const uploadIds: string[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const requestedNames = new Map<string, string>();
    for (const ref of parsed.data.files) {
      const uploadId = extractUploadIdFromRef(ref.id);
      if (!uploadId) {
        return c.json({ error: `Invalid upload reference: "${ref.id}"` }, 400);
      }
      if (seenIds.has(uploadId)) {
        return c.json({ error: `Duplicate upload reference: "${uploadId}"` }, 400);
      }
      const safeName = sanitizeBundleFilename(ref.name);
      if (!safeName) {
        return c.json({ error: `Invalid model filename: "${ref.name}"` }, 400);
      }
      const normalizedName = safeName.toLowerCase();
      if (seenNames.has(normalizedName)) {
        return c.json({ error: `Duplicate model filename: "${safeName}"` }, 400);
      }
      seenIds.add(uploadId);
      seenNames.add(normalizedName);
      uploadIds.push(uploadId);
      requestedNames.set(uploadId, safeName);
    }

    const { orgId } = principal;
    const loaded = await withOrgTx(orgId, async (tx) => {
      const rows = await tx
        .select()
        .from(tusUploads)
        .where(
          and(
            eq(tusUploads.orgId, orgId),
            inArray(tusUploads.id, uploadIds),
            isNotNull(tusUploads.completedAt),
            isNull(tusUploads.consumedAt),
            gt(tusUploads.expiresAt, new Date()),
          ),
        );

      if (rows.length !== uploadIds.length) {
        return { kind: "missing_uploads" as const };
      }

      const inboxSource = await findWritableManagedInbox(tx, orgId);
      if (!inboxSource) {
        return { kind: "no_inbox" as const };
      }

      const rowMap = new Map(rows.map((row) => [row.id, row]));
      return {
        kind: "ok" as const,
        inboxSource,
        orderedRows: uploadIds.map((id) => rowMap.get(id)!),
      };
    });

    if (loaded.kind === "missing_uploads") {
      return c.json({ error: "One or more uploads are missing, incomplete, expired, or consumed" }, 404);
    }
    if (loaded.kind === "no_inbox") {
      return c.json({ error: "No Managed Inbox storage source configured for this workspace" }, 404);
    }

    const inboxDriver = createStorageDriver(loaded.inboxSource);
    if (inboxDriver.isReadOnly) {
      return c.json({ error: new ReadOnlyStorageError().message }, 403);
    }

    const modelSetId = crypto.randomUUID();
    const stagedData: Array<{
      uploadId: string;
      filename: string;
      stagingPath: string;
      stagingSourceId: string;
      permanentPath: string;
      sizeBytes: number;
      sha256: string;
      mtimeMs: number;
      format: string;
      category: string;
      role: string;
    }> = [];

    for (const row of loaded.orderedRows) {
      const targetFilename = requestedNames.get(row.id) ?? row.filename;
      const sourceRow =
        row.storageSourceId === loaded.inboxSource.id
          ? loaded.inboxSource
          : await withOrgTx(orgId, async (tx) => {
              const [src] = await tx
                .select()
                .from(storageSources)
                .where(and(eq(storageSources.id, row.storageSourceId), eq(storageSources.orgId, orgId)))
                .limit(1);
              return src ?? null;
            });

      if (!sourceRow) {
        return c.json({ error: "Upload staging storage source is unavailable" }, 404);
      }

      const sourceDriver = createStorageDriver(sourceRow);
      const bytes = await sourceDriver.readBytes(row.relativePath);
      const stat = await inboxDriver.writeBytes(
        `manyfold/${modelSetId}/${targetFilename}`,
        bytes,
      );
      const sha256 = row.sha256 ?? crypto.createHash("sha256").update(bytes).digest("hex");
      const format = detectFileFormat(targetFilename);
      const category = classifyFileFormat(format);

      stagedData.push({
        uploadId: row.id,
        filename: targetFilename,
        stagingPath: row.relativePath,
        stagingSourceId: sourceRow.id,
        permanentPath: stat.relativePath,
        sizeBytes: stat.sizeBytes,
        sha256,
        mtimeMs: stat.mtimeMs,
        format,
        category,
        role: inferArtifactRole(targetFilename),
      });
    }

    const formats = new Set(stagedData.map((item) => item.format));
    const cadEngine = formats.has("sc") ? "solidcraft" : formats.has("fcstd") ? "freecad" : null;
    const commercial = isCommercialAllowed(undefined, "UNKNOWN", "owned");

    const queuedJobs = await withOrgTx(orgId, async (tx) => {
      await tx.insert(modelSets).values({
        id: modelSetId,
        orgId,
        name: parsed.data.name,
        licenseSpdx: "UNKNOWN",
        usageRights: "owned",
        commercialPrintsAllowed: commercial,
        cadEngine,
        cadMetadataJson: cadEngine ? { cadEngine, source: "manyfold-v0" } : { source: "manyfold-v0" },
      });

      const createdJobs: Array<{ jobId: string; jobType: string }> = [];

      for (let idx = 0; idx < stagedData.length; idx++) {
        const item = stagedData[idx]!;
        const [entry] = await tx
          .insert(fileEntries)
          .values({
            orgId,
            storageSourceId: loaded.inboxSource.id,
            relativePath: item.permanentPath,
            filename: item.filename,
            format: item.format,
            category: item.category,
            sizeBytes: item.sizeBytes,
            sha256: item.sha256,
            mtimeMs: item.mtimeMs,
            licenseSpdx: "UNKNOWN",
            usageRights: "owned",
            commercialPrintsAllowed: commercial,
          })
          .returning({ id: fileEntries.id });

        await tx.insert(modelSetItems).values({
          modelSetId,
          fileEntryId: entry!.id,
          sortOrder: idx,
          role: item.role,
        });

        if (shouldEnqueueGeometryJob(item.format, item.category)) {
          const jobType = item.format === "zip" ? "scan_storage_source" : "process_geometry";
          const createdJob = await insertJobRow(tx, {
            orgId,
            jobType,
            lane: "interactive",
            payload:
              jobType === "scan_storage_source"
                ? { storageSourceId: loaded.inboxSource.id, fileEntryId: entry!.id }
                : { fileEntryId: entry!.id },
          });
          if (createdJob) {
            createdJobs.push({ jobId: createdJob.id, jobType });
          }
        }
      }

      await tx
        .update(tusUploads)
        .set({ consumedAt: new Date() })
        .where(and(eq(tusUploads.orgId, orgId), inArray(tusUploads.id, uploadIds)));

      return createdJobs;
    });

    for (const item of stagedData) {
      if (item.stagingSourceId === loaded.inboxSource.id) {
        await inboxDriver.deleteObject(item.stagingPath).catch(() => undefined);
      }
    }

    for (const job of queuedJobs) {
      await publishLiveEvent({
        type: "job.queued",
        orgId,
        jobId: job.jobId,
        message: `Queued ${job.jobType}`,
        timestamp: new Date().toISOString(),
      });
    }

    return c.json(
      {
        id: modelSetId,
        name: parsed.data.name,
        url: `/models/${modelSetId}`,
        files: stagedData.map((item) => ({
          name: item.filename,
          format: item.format,
          sizeBytes: item.sizeBytes,
          sha256: item.sha256,
        })),
      },
      201,
      {
        Location: `/models/${modelSetId}`,
        "Content-Type": MANYFOLD_MEDIA_TYPE,
      },
    );
  });

  app.get("/models/:id", async (c) => {
    const id = c.req.param("id");
    if (!id) {
      return c.json({ error: "Missing model ID" }, 400);
    }
    const accept = (c.req.header("accept") ?? "").toLowerCase();
    const wantsJson =
      (accept.includes(MANYFOLD_MEDIA_TYPE) || accept.includes("application/json")) &&
      !accept.includes("text/html");

    if (!wantsJson) {
      const baseOrigin = config.serveWebDist ? "" : config.webOrigin.replace(/\/+$/, "");
      return c.redirect(`${baseOrigin}/?tab=model-sets&modelSetId=${encodeURIComponent(id)}`, 302);
    }

    let authorized = false;
    const authResponse = await requireAuth(c, async () => {
      authorized = true;
    });
    if (!authorized) {
      return authResponse ?? c.json({ error: "Authentication required" }, 401);
    }

    const { orgId } = c.get("principal");
    const data = await withOrgTx(orgId, async (tx) => {
      const [setRow] = await tx
        .select()
        .from(modelSets)
        .where(and(eq(modelSets.id, id), eq(modelSets.orgId, orgId)))
        .limit(1);
      if (!setRow) return null;

      const files = await tx
        .select({
          file: fileEntries,
          role: modelSetItems.role,
          sortOrder: modelSetItems.sortOrder,
        })
        .from(modelSetItems)
        .innerJoin(fileEntries, eq(modelSetItems.fileEntryId, fileEntries.id))
        .where(and(eq(modelSetItems.modelSetId, id), availableBytes()))
        .orderBy(modelSetItems.sortOrder);

      return {
        ...setRow,
        files: files.map((f) => ({ ...f.file, role: f.role, sortOrder: f.sortOrder })),
      };
    });

    if (!data) {
      return c.json({ error: "Model Set not found" }, 404);
    }

    return c.json(data, 200);
  });

  return app;
}

export const manyfoldRoutes = createManyfoldRoutes();
