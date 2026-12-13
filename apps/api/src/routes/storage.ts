import crypto from "node:crypto";
import path from "node:path";
import { Hono } from "hono";
import { and, desc, eq } from "drizzle-orm";
import {
  CreateStorageSourceSchema,
  classifyFileFormat,
  detectFileFormat,
} from "@enmesh/shared";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { fileEntries, storageSources, withOrgTx } from "../db/index.js";
import { enqueueJob } from "../jobs/queue.js";
import {
  ReadOnlyStorageError,
  createStorageDriver,
  isAllowedLocalLibraryRoot,
} from "../storage/index.js";

export const storageRoutes = new Hono<{ Variables: AppVariables }>();

storageRoutes.use("*", requireAuth);

storageRoutes.get("/", async (c) => {
  const { orgId } = c.get("principal");
  const rows = await withOrgTx(orgId, (tx) =>
    tx
      .select()
      .from(storageSources)
      .where(eq(storageSources.orgId, orgId))
      .orderBy(desc(storageSources.isManagedInbox), storageSources.createdAt),
  );
  return c.json({ items: rows });
});

storageRoutes.post("/", async (c) => {
  const { orgId } = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateStorageSourceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid storage source payload", details: parsed.error.flatten() }, 400);
  }

  const input = parsed.data;
  if (input.kind === "local_ro") {
    if (!input.rootPath) {
      return c.json({ error: "rootPath is required for local_ro storage sources" }, 400);
    }
    if (!isAllowedLocalLibraryRoot(input.rootPath)) {
      return c.json({ error: "rootPath is outside ENMESH_LIBRARY_ROOTS allowlist" }, 400);
    }
    if (input.isManagedInbox) {
      return c.json({ error: "A read-only local_ro source cannot be set as the Managed Inbox" }, 400);
    }
  }

  const configJson: Record<string, unknown> =
    input.kind === "s3"
      ? {
          s3Bucket: input.s3Bucket,
          s3Prefix: input.s3Prefix ?? "",
          s3Endpoint: input.s3Endpoint || undefined,
          s3Region: input.s3Region ?? "auto",
        }
      : { rootPath: input.rootPath };

  const created = await withOrgTx(orgId, async (tx) => {
    const [row] = await tx
      .insert(storageSources)
      .values({
        orgId,
        name: input.name,
        kind: input.kind,
        isManagedInbox: input.isManagedInbox,
        configJson,
        scanScheduleCron: input.scanScheduleCron,
      })
      .returning();
    return row!;
  });

  const job = await enqueueJob({
    orgId,
    jobType: "scan_storage_source",
    lane: "ingest",
    payload: { storageSourceId: created.id },
  });

  return c.json({ storageSource: created, scanJob: job }, 201);
});

storageRoutes.post("/:id/scan", async (c) => {
  const { orgId } = c.get("principal");
  const sourceId = c.req.param("id");

  const [source] = await withOrgTx(orgId, (tx) =>
    tx
      .select()
      .from(storageSources)
      .where(and(eq(storageSources.id, sourceId), eq(storageSources.orgId, orgId)))
      .limit(1),
  );

  if (!source) return c.json({ error: "Storage source not found" }, 404);
  if (source.configJson.nasSync === true) {
    return c.json({ error: "Run NAS sync on the computer that mounts the library." }, 409);
  }

  const job = await enqueueJob({
    orgId,
    jobType: "scan_storage_source",
    lane: "ingest",
    payload: { storageSourceId: source.id },
  });

  return c.json({ job }, 202);
});

/**
 * Uploads a 3D model, archive, or companion media file directly into the workspace's Managed Inbox.
 * Strictly rejects uploads targeting a `local_ro` NAS volume.
 */
storageRoutes.post("/upload", async (c) => {
  const { orgId } = c.get("principal");
  const formData = await c.req.formData().catch(() => null);
  if (!formData) return c.json({ error: "Expected multipart/form-data" }, 400);

  const file = formData.get("file");
  const folder = String(formData.get("folder") ?? "uploads")
    .replace(/[^a-zA-Z0-9/_-]+/g, "-")
    .replace(/^\/+|\/+$/g, "");
  const requestedSourceId = formData.get("storageSourceId")?.toString();

  if (!(file instanceof File)) {
    return c.json({ error: "Missing multipart file field" }, 400);
  }

  const [targetSource] = await withOrgTx(orgId, (tx) =>
    requestedSourceId
      ? tx
          .select()
          .from(storageSources)
          .where(and(eq(storageSources.id, requestedSourceId), eq(storageSources.orgId, orgId)))
          .limit(1)
      : tx
          .select()
          .from(storageSources)
          .where(and(eq(storageSources.orgId, orgId), eq(storageSources.isManagedInbox, true)))
          .limit(1),
  );

  if (!targetSource) {
    return c.json({ error: "No Managed Inbox storage source configured for this workspace" }, 404);
  }

  const driver = createStorageDriver(targetSource);
  if (driver.isReadOnly) {
    return c.json({ error: new ReadOnlyStorageError().message }, 403);
  }

  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const sha256 = crypto.createHash("sha256").update(rawBuffer).digest("hex");
  const safeFilename = path.basename(file.name).replace(/[^\w.\- ()+]/g, "_");
  const relativePath = `${folder || "uploads"}/${Date.now()}-${safeFilename}`;

  const stat = await driver.writeBytes(relativePath, rawBuffer);
  const format = detectFileFormat(safeFilename);
  const category = classifyFileFormat(format);

  const entry = await withOrgTx(orgId, async (tx) => {
    const [inserted] = await tx
      .insert(fileEntries)
      .values({
        orgId,
        storageSourceId: targetSource.id,
        relativePath: stat.relativePath,
        filename: safeFilename,
        format,
        category,
        sizeBytes: stat.sizeBytes,
        sha256,
        mtimeMs: stat.mtimeMs,
      })
      .returning();
    return inserted!;
  });

  const jobType = format === "zip" ? "scan_storage_source" : "process_geometry";
  const job = await enqueueJob({
    orgId,
    jobType,
    lane: "interactive",
    payload:
      jobType === "scan_storage_source"
        ? { storageSourceId: targetSource.id, fileEntryId: entry.id }
        : { fileEntryId: entry.id },
  });

  return c.json({ fileEntry: entry, job }, 201);
});
