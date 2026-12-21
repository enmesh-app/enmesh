import { randomUUID } from "node:crypto";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import sharp from "sharp";
import { z } from "zod";
import { inventoryKinds, JournalNoteSchema, type Journal } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { runNotes, runPhotos, withOrgTx, workspacePrinters as machines } from "../db/index.js";
import { readRuns } from "./run-history.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const runKey = z.templateLiteral([z.enum(["attempt:", "job:", "run:", "queue:"]), z.uuid()]).transform(key => key.toLowerCase());
const photoKey = z.object({ key: runKey, id: z.uuid() });
const edit = z.strictObject({ version: z.uuid().nullable(), note: JournalNoteSchema });

export const journal = new Hono<{ Variables: AppVariables }>();
journal.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const user = c.get("principal");
  if (user.authMethod === "api_key" && !hasRequiredScopes(user, ["read", "write"], "any")) {
    return c.json({ error: "Workspace read permission required." }, 403);
  }
  if (!["GET", "HEAD"].includes(c.req.method)) {
    if (!hasRequiredScopes(user, ["write"])) return c.json({ error: "Workspace write permission required." }, 403);
    const photo = c.req.method === "POST";
    const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== (photo ? "multipart/form-data" : "application/json")) return c.json({ error: "Check the request format." }, 415);
    // Multipart forms can come from another site. Require the workspace header our client sets.
    if (photo && c.req.header("X-Enmesh-Org-Id") !== user.orgId) return c.json({ error: "Choose a workspace." }, 403);
  }
  await next();
});

journal.get("/", async c => {
  const { orgId } = c.get("principal");
  const result = await withOrgTx(orgId, async tx => {
    const runs = await readRuns(tx, orgId);
    const printers = await tx.select({ id: machines.id, name: machines.name, disconnected: machines.disconnected })
      .from(machines).where(and(eq(machines.orgId, orgId), notInArray(machines.kind, [...inventoryKinds]))).orderBy(machines.name);
    const notes = await tx.select().from(runNotes).where(eq(runNotes.orgId, orgId));
    const byKey = new Map(notes.map(note => [note.runKey, note]));
    const photos = await tx.select({ key: runPhotos.runKey, id: runPhotos.id }).from(runPhotos)
      .where(eq(runPhotos.orgId, orgId)).orderBy(runPhotos.createdAt);
    const ids = new Map<string, string[]>();
    for (const photo of photos) ids.set(photo.key, [...(ids.get(photo.key) ?? []), photo.id]);
    return { printers, items: runs.map(row => {
      const saved = byKey.get(row.key);
      return { ...row, version: saved?.version ?? null, photos: ids.get(row.key) ?? [],
        note: saved?.note ?? { notes: "", tags: [], failure: "", fix: "", energyKwh: null, energySource: "measured" as const } };
    }) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  return c.json<Journal>(result);
});

// Serialize changes on the source row, including concurrent first edits and
// photo uploads. A linked controller observation belongs to its build attempt.
async function lockRun(tx: Tx, orgId: string, key: string) {
  const [kind, id] = key.split(":");
  const scope = sql`org_id = ${orgId}::uuid AND id = ${id}::uuid`;
  const source = kind === "attempt"
    ? sql`build_attempts WHERE ${scope} AND status IN ('done','failed','partial','cancelled','unknown')`
    : kind === "job"
      ? sql`printer_jobs WHERE ${scope} AND attempt_id IS NULL AND queue_run_id IS NULL AND outcome IN ('done','failed')`
      : kind === "queue" ? sql`queue_runs WHERE ${scope} AND outcome IS NOT NULL` : sql`print_runs WHERE ${scope}`;
  return (await tx.execute(sql`SELECT id FROM ${source} FOR UPDATE`)).rows.length > 0;
}

journal.put("/:key", bodyLimit({ maxSize: 64_000 }), async c => {
  const { orgId } = c.get("principal");
  const parsed = runKey.safeParse(c.req.param("key"));
  const input = edit.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !input.success) return c.json({ error: "Check the print notes." }, 400);
  const { version, note } = input.data;
  const key = parsed.data;
  const result = await withOrgTx(orgId, async tx => {
    if (!await lockRun(tx, orgId, key)) return "missing";
    const saved = version === null
      ? await tx.insert(runNotes).values({ orgId, runKey: key, note }).onConflictDoNothing().returning()
      : await tx.update(runNotes).set({ note, version: randomUUID() }).where(and(
        eq(runNotes.orgId, orgId), eq(runNotes.runKey, key), eq(runNotes.version, version))).returning();
    return saved.length ? "saved" : "conflict";
  });
  if (result === "missing") return c.json({ error: "Print not found." }, 404);
  if (result === "conflict") return c.json({ error: "These notes changed. Reload them before saving." }, 409);
  return c.json({ saved: true });
});

journal.post("/:key/photos", bodyLimit({ maxSize: 5_064_000 }), async c => {
  const { orgId } = c.get("principal");
  const key = runKey.safeParse(c.req.param("key"));
  const file = (await c.req.formData().catch(() => null))?.get("photo");
  if (!key.success || !file || typeof file === "string" || file.size > 5_000_000) {
    return c.json({ error: "Choose one photo up to 5 MB." }, 400);
  }
  let bytes: Buffer;
  try {
    const image = sharp(await file.arrayBuffer(), { limitInputPixels: 24_000_000, failOn: "error" });
    const { format, pages } = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(format) || (pages ?? 1) !== 1) throw new Error();
    bytes = await image.rotate().resize(1800, 1800, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  } catch {
    return c.json({ error: "Choose a JPEG, PNG or WebP photo up to 24 megapixels." }, 400);
  }
  const result = await withOrgTx(orgId, async tx => {
    if (!await lockRun(tx, orgId, key.data)) return "missing";
    const photos = await tx.select({ id: runPhotos.id }).from(runPhotos)
      .where(and(eq(runPhotos.orgId, orgId), eq(runPhotos.runKey, key.data)));
    if (photos.length >= 4) return "full";
    await tx.insert(runPhotos).values({ orgId, runKey: key.data, bytes });
    return "saved";
  });
  if (result === "missing") return c.json({ error: "Print not found." }, 404);
  if (result === "full") return c.json({ error: "Keep up to four photos per print." }, 409);
  return c.json({ saved: true }, 201);
});

function photoWhere(orgId: string, key: string, id: string) {
  return and(eq(runPhotos.orgId, orgId), eq(runPhotos.runKey, key), eq(runPhotos.id, id));
}

journal.get("/:key/photos/:id", async c => {
  const { orgId } = c.get("principal");
  const input = photoKey.safeParse(c.req.param());
  if (!input.success) return c.json({ error: "Invalid photo." }, 400);
  const [photo] = await withOrgTx(orgId, tx => tx.select({ bytes: runPhotos.bytes }).from(runPhotos)
    .where(photoWhere(orgId, input.data.key, input.data.id)));
  if (!photo) return c.json({ error: "Photo not found." }, 404);
  return c.body(new Uint8Array(photo.bytes), 200, { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff" });
});

journal.delete("/:key/photos/:id", async c => {
  const { orgId } = c.get("principal");
  const input = photoKey.safeParse(c.req.param());
  if (!input.success) return c.json({ error: "Invalid photo." }, 400);
  const [removed] = await withOrgTx(orgId, tx => tx.delete(runPhotos)
    .where(photoWhere(orgId, input.data.key, input.data.id)).returning({ id: runPhotos.id }));
  return removed ? c.json({ saved: true }) : c.json({ error: "Photo not found." }, 404);
});
