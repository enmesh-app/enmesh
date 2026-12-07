import crypto from "node:crypto";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { and, eq, gt, isNull, like } from "drizzle-orm";
import { CAPTURE_SCOPE } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { storageSources, tusUploads, withOrgTx } from "../db/index.js";
import { overlapsReadOnlyLibrary } from "../storage/local-guard.js";
import { ReadOnlyStorageError, createStorageDriver } from "../storage/index.js";
import {
  MAX_MANYFOLD_FILE_BYTES,
  findWritableManagedInbox,
  parseTusUploadMetadata,
  sanitizeBundleFilename,
  sanitizeFilenameForExtensions,
} from "./ingest-helpers.js";

export const CAPTURE_STAGING = ".capture-staging";
export const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const TUS_TTL_MS = 24 * 60 * 60 * 1000;
const CAPTURE_EXTENSIONS = new Set([
  ".stl",
  ".3mf",
  ".obj",
  ".ply",
  ".glb",
  ".gltf",
  ".step",
  ".stp",
  ".iges",
  ".igs",
  ".f3d",
  ".f3z",
  ".3dm",
  ".fbx",
  ".fcstd",
  ".sc",
  ".zip",
  ".7z",
  ".rar",
  ".tar",
  ".tgz",
  ".tar.gz",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

export function registerTusUploadRoutes(
  app: Hono<{ Variables: AppVariables }>,
  purpose: "capture" | "manyfold",
) {
  const capture = purpose === "capture";
  const staging = capture ? CAPTURE_STAGING : "manyfold-staging";
  const maxBytes = capture ? MAX_CAPTURE_BYTES : MAX_MANYFOLD_FILE_BYTES;
  const sanitizeFilename = capture
    ? (filename: string) => sanitizeFilenameForExtensions(filename, CAPTURE_EXTENSIONS)
    : sanitizeBundleFilename;
  const scopes = capture ? [CAPTURE_SCOPE] : ["upload", "write"];
  const scopeError = capture
    ? "A Capture API key is required."
    : "API key requires 'upload' and 'write' scopes";
  const limitError = capture
    ? "Upload exceeds the 64 MiB file limit."
    : "Upload exceeds the 32 MiB Manyfold file limit";
  const uploadPath = "/upload";
  const itemPath = "/upload/:id";
  const locationPrefix = capture ? "/api/v1/storage" : "";

  app.post(uploadPath, requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, scopes, "all")) {
      return c.json({ error: scopeError }, 403);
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
    if (uploadLength > maxBytes) {
      return c.json({ error: limitError }, 413);
    }

    const metadata = parseTusUploadMetadata(c.req.header("upload-metadata"));
    const safeFilename = metadata.filename ? sanitizeFilename(metadata.filename) : null;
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
    const relativePath = `${staging}/${uploadId}/${safeFilename}`;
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
        Location: `${locationPrefix}${uploadPath}/${uploadId}`,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
      },
    });
  });

  app.on(["GET", "HEAD"], itemPath, requireAuth, async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, scopes, "all")) {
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
            like(tusUploads.relativePath, `${staging}/%`),
            ...(capture ? [eq(tusUploads.userId, principal.userId)] : []),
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

  app.patch(itemPath, requireAuth, bodyLimit({ maxSize: maxBytes }), async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, scopes, "all")) {
      return c.json({ error: scopeError }, 403);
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
    const chunk = Buffer.from(await c.req.arrayBuffer());
    if (chunk.length === 0 || chunk.length > maxBytes) {
      return c.json({ error: "Invalid upload chunk size." }, 413);
    }
    return withOrgTx(orgId, async (tx) => {
      const [row] = await tx
        .select()
        .from(tusUploads)
        .where(
          and(
            eq(tusUploads.id, uploadId),
            eq(tusUploads.orgId, orgId),
            like(tusUploads.relativePath, `${staging}/%`),
            ...(capture ? [eq(tusUploads.userId, principal.userId)] : []),
            isNull(tusUploads.consumedAt),
            gt(tusUploads.expiresAt, new Date()),
          ),
        )
        .limit(1)
        .for("update");
      if (!row) return c.json({ error: "Upload session not found or expired" }, 404);

      const [source] = await tx
        .select()
        .from(storageSources)
        .where(and(eq(storageSources.id, row.storageSourceId), eq(storageSources.orgId, orgId)))
        .limit(1);
      if (!source) return c.json({ error: "Upload storage source is unavailable" }, 404);

      const driver = createStorageDriver(source);
      if (driver.isReadOnly) {
        return c.json({ error: new ReadOnlyStorageError().message }, 403);
      }

      if (requestedOffset !== row.uploadOffset) {
        return c.json({ error: "Upload-Offset mismatch" }, 409);
      }

      const newOffset = row.uploadOffset + chunk.length;
      if (newOffset > row.uploadLength) {
        return c.json({ error: "Uploaded chunk exceeds declared Upload-Length" }, 413);
      }

      let combined = chunk;
      if (row.uploadOffset > 0) {
        const existingBytes = await driver.readBytes(row.relativePath);
        if (existingBytes.length < row.uploadOffset) {
          return c.json({ error: "The upload no longer has all saved bytes." }, 409);
        }
        combined = Buffer.concat([existingBytes.subarray(0, row.uploadOffset), chunk]);
      }

      if (
        capture &&
        (!source.isManagedInbox || (await overlapsReadOnlyLibrary(tx, driver, [row.relativePath])))
      ) {
        return c.json({ error: "Capture requires a writable Managed Inbox." }, 403);
      }
      await driver.writeBytes(row.relativePath, combined);

      const isComplete = newOffset === row.uploadLength;
      const sha256 = isComplete ? crypto.createHash("sha256").update(combined).digest("hex") : null;

      await tx
        .update(tusUploads)
        .set({
          uploadOffset: newOffset,
          ...(isComplete ? { sha256, completedAt: new Date() } : {}),
        })
        .where(and(eq(tusUploads.id, uploadId), eq(tusUploads.orgId, orgId)));

      return new Response(null, {
        status: 204,
        headers: {
          "Tus-Resumable": "1.0.0",
          "Upload-Offset": String(newOffset),
        },
      });
    });
  });
}
