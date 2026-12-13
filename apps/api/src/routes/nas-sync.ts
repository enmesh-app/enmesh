import { randomUUID } from "node:crypto";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import sharp from "sharp";
import { classifyFileFormat, detectFileFormat, NasSyncSchema, type NasSyncRequest } from "@enmesh/shared";
import { requireApiKey, type AppVariables } from "../auth/middleware.js";
import { fileEntries, storageSources, withOrgTx } from "../db/index.js";
import { createDerivativesDriver } from "../storage/index.js";
import { overlapsReadOnlyLibrary } from "../storage/local-guard.js";

export const nasRoutes = new Hono<{ Variables: AppVariables }>();

// The key label binds the scanner to a single virtual library, even after key rotation.
function library(orgId: string, name: string) {
  return and(eq(storageSources.orgId, orgId), eq(storageSources.name, name),
    eq(storageSources.kind, "local_ro"), sql`${storageSources.configJson} @> '{"nasSync":true}'`);
}

async function start(orgId: string, name: string) {
  const runId = randomUUID();
  await withOrgTx(orgId, async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${orgId}), hashtext(${name}))`);
    const [source] = await tx.select({ id: storageSources.id }).from(storageSources).where(library(orgId, name));
    if (source) {
      await tx.update(storageSources).set({ nasRunId: runId })
        .where(and(eq(storageSources.id, source.id), eq(storageSources.orgId, orgId)));
    } else {
      await tx.insert(storageSources).values({
        orgId, name, kind: "local_ro", nasRunId: runId, configJson: { nasSync: true },
      });
    }
  });
  return { runId };
}

async function thumbnail(input: Extract<NasSyncRequest, { action: "preview" }>) {
  const bytes = Buffer.from(input.png, "base64");
  if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return null;
  // Decode and encode again to discard ancillary chunks and trailing data.
  try {
    const image = sharp(bytes, { limitInputPixels: 256 * 256 });
    const info = await image.metadata();
    if (info.width !== 256 || info.height !== 256 || info.format !== "png") return null;
    return await image.webp().toBuffer();
  } catch {
    return null;
  }
}

nasRoutes.post("/", requireApiKey, bodyLimit({ maxSize: 540 * 1024 }), async c => {
  const { orgId, nasLibrary } = c.get("principal");
  if (!nasLibrary) return c.json({ error: "Use a dedicated NAS sync key." }, 403);
  const parsed = NasSyncSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid NAS sync request." }, 400);
  const input = parsed.data;
  if (input.action === "start") return c.json(await start(orgId, nasLibrary));
  const preview = input.action === "preview" ? await thumbnail(input) : null;
  if (input.action === "preview" && !preview) return c.json({ error: "Invalid NAS thumbnail." }, 400);

  return withOrgTx(orgId, async tx => {
    // Serialize a library's updates. A newer start invalidates older scans.
    const [source] = await tx.select({ id: storageSources.id }).from(storageSources)
      .where(and(library(orgId, nasLibrary), eq(storageSources.nasRunId, input.runId))).for("update");
    if (!source) return c.json({ error: "The scan expired. Start a new scan." }, 409);
    const inLibrary = and(eq(fileEntries.orgId, orgId), eq(fileEntries.storageSourceId, source.id));

    if (input.action === "finish") {
      const [seen] = await tx.select({ total: count() }).from(fileEntries)
        .where(and(inLibrary, eq(fileEntries.nasSeenIn, input.runId)));
      if (seen?.total !== input.count) return c.json({ error: "Incomplete scan." }, 409);
      // Empty mounts can mean the share disconnected. Keep the last catalog in that case.
      if (!input.count) {
        const [previous] = await tx.select({ id: fileEntries.id }).from(fileEntries).where(inLibrary).limit(1);
        if (previous) return c.json({ error: "Empty scan. Make sure that the NAS is mounted." }, 409);
      }
      await tx.update(fileEntries).set({ nasMissing: true })
        .where(and(inLibrary, eq(fileEntries.nasMissing, false), sql`${fileEntries.nasSeenIn} <> ${input.runId}`));
      await tx.update(storageSources).set({
        nasRunId: null, fileCount: input.count, lastScannedAt: new Date(), updatedAt: new Date(),
      }).where(and(eq(storageSources.id, source.id), eq(storageSources.orgId, orgId)));
      const event = { type: "job.completed", orgId, storageSourceId: source.id, timestamp: new Date().toISOString() };
      await tx.execute(sql`SELECT pg_notify('enmesh_events', ${JSON.stringify(event)})`);
      return c.json({ count: input.count });
    }

    const matches = and(inLibrary, eq(fileEntries.relativePath, input.relativePath), isNull(fileEntries.innerPath));
    const [file] = await tx.select().from(fileEntries).where(matches).for("update");
    if (input.action === "file") {
      const changed = file?.sha256 !== input.sha256;
      const fields = {
        sha256: input.sha256, sizeBytes: input.sizeBytes, mtimeMs: input.mtimeMs,
        nasSeenIn: input.runId, nasMissing: false,
        ...(changed ? { thumbnailKey: null, dimensionsMm: null, updatedAt: new Date() } : {}),
      };
      if (file) {
        await tx.update(fileEntries).set(fields).where(matches);
      } else {
        const filename = input.relativePath.split("/").at(-1)!;
        const format = detectFileFormat(filename);
        await tx.insert(fileEntries).values({
          ...fields, orgId, storageSourceId: source.id, relativePath: input.relativePath,
          filename, format, category: classifyFileFormat(format),
        });
      }
      return c.json({ needsPreview: changed || !file?.thumbnailKey });
    }

    if (!file || file.nasSeenIn !== input.runId || file.sha256 !== input.sha256 || !preview) {
      return c.json({ error: "The file changed. Send its current metadata first." }, 409);
    }
    const driver = createDerivativesDriver();
    const thumbnailKey = `thumbnails/${orgId}/${file.id}.webp`;
    if (await overlapsReadOnlyLibrary(tx, driver, [thumbnailKey])) {
      return c.json({ error: "The thumbnail folder overlaps a read-only library." }, 403);
    }
    await driver.writeBytes(thumbnailKey, preview);
    await tx.update(fileEntries).set({ thumbnailKey, dimensionsMm: input.dimensionsMm, updatedAt: new Date() })
      .where(matches);
    return c.json({ ok: true });
  });
});
