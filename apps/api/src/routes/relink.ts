import { createHash } from "node:crypto";
import { readdir, lstat } from "node:fs/promises";
import { posix } from "node:path";
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { ImportPathSchema, RelinkApplySchema, RelinkPreviewSchema, type RelinkPage } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { fileEntries as files, libraryRelinks as links, storageSources as sources, withOrgTx } from "../db/index.js";
import { createStorageDriver, LocalStorageDriver } from "../storage/index.js";
import { visibleFile } from "./file-visibility.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
// A scan-only destination can step aside. Do not hide another build or its archive members.
const inUse = sql<boolean>`EXISTS (
  SELECT 1 FROM file_entries d
  WHERE d.org_id = file_entries.org_id AND (d.id = file_entries.id OR d.parent_archive_id = file_entries.id)
  AND (
    EXISTS (SELECT 1 FROM model_set_items m WHERE m.file_entry_id = d.id)
    OR EXISTS (SELECT 1 FROM printventory_records p WHERE p.org_id = d.org_id AND p.file_id = d.id)
    OR EXISTS (SELECT 1 FROM print_queue_items q WHERE q.org_id = d.org_id AND q.file_entry_id = d.id)
    OR EXISTS (SELECT 1 FROM print_runs r WHERE r.org_id = d.org_id AND r.file_entry_id = d.id)
    OR EXISTS (SELECT 1 FROM library_relinks l WHERE l.org_id = d.org_id AND l.original_id = d.id)
  )
)`;
const fields = {
  id: files.id, path: files.relativePath, library: files.storageSourceId, sha256: files.sha256,
  format: files.format, mtime: files.mtimeMs, shadow: files.relinkShadow,
};
const prefix = (folder: string) => folder ? folder + "/" : "";
const inFolder = (folder: string) => sql`starts_with(${files.relativePath}, ${prefix(folder)})`;
const physical = (org: string) => and(eq(files.orgId, org), isNull(files.innerPath),
  isNull(files.parentArchiveId), isNull(files.trashState), isNull(files.nasSeenIn));
const safePath = (path: string) => ImportPathSchema.shape.path.safeParse(path).success;

function conflict(message = "The library changed. Preview the files again."): never {
  throw new HTTPException(409, { res: Response.json({ error: message }, { status: 409 }) });
}

async function library(tx: Tx, org: string, id: string) {
  const [source] = await tx.select().from(sources).where(and(eq(sources.orgId, org), eq(sources.id, id),
    eq(sources.kind, "local_ro"), eq(sources.isManagedInbox, false)));
  if (!source || source.configJson.nasSync || !source.configJson.rootPath) conflict("Choose a mounted read-only library.");
  const driver = createStorageDriver(source);
  if (!(driver instanceof LocalStorageDriver)) conflict();
  return { driver, root: String(source.configJson.rootPath) };
}

async function online(root: string) {
  // A disconnected share can leave an empty directory behind.
  return readdir(root).then(entries => entries.length > 0, () => false);
}

async function digest(driver: LocalStorageDriver, path: string) {
  if (!safePath(path)) return null;
  try {
    await driver.assertConfinedFile(path);
    const before = await driver.stat(path);
    const hash = createHash("sha256");
    for await (const chunk of await driver.readStream(path)) hash.update(chunk);
    const after = await driver.stat(path);
    if (after.sizeBytes !== before.sizeBytes || after.mtimeMs !== before.mtimeMs) return null;
    return hash.digest("hex");
  } catch { return null; }
}

export const relinkRoutes = new Hono<{ Variables: AppVariables }>();
relinkRoutes.use("*", requireAuth, bodyLimit({ maxSize: 512 * 1024 }), async (c, next) => {
  if (!hasRequiredScopes(c.get("principal"), ["catalog:write", "write"], "any")) {
    return c.json({ error: "Catalog write permission required." }, 403);
  }
  c.header("Cache-Control", "private, no-store");
  await next();
});

relinkRoutes.post("/preview", async c => {
  const org = c.get("principal").orgId;
  const input = RelinkPreviewSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Choose two libraries and valid relative folders." }, 400);
  const { from, to, oldFolder, newFolder, after } = input.data;
  const mapped = (path: string) => prefix(newFolder) + path.slice(prefix(oldFolder).length);
  const { old, dest, originals, candidates } = await withOrgTx(org, async tx => {
    const old = await library(tx, org, from);
    const dest = await library(tx, org, to);
    const originals = await tx.select(fields).from(files).where(and(physical(org), visibleFile(),
      eq(files.storageSourceId, from), inFolder(oldFolder), after ? gt(files.id, after) : undefined))
      .orderBy(asc(files.id)).limit(51);
    const page = originals.slice(0, 50);
    const hashes = page.flatMap(f => f.sha256 ? [f.sha256] : []);
    const candidates = await tx.select({ ...fields, inUse }).from(files).where(and(physical(org), visibleFile(),
      eq(files.storageSourceId, to), inFolder(newFolder), or(inArray(files.sha256, hashes),
        inArray(files.relativePath, page.map(f => mapped(f.path)))))).orderBy(files.relativePath).limit(501);
    return { old, dest, originals, candidates };
  });
  if (!await online(dest.root)) conflict("The destination is empty or unavailable. Reconnect it and scan again.");
  if (candidates.length > 500) conflict("Too many copies. Choose a narrower destination folder.");
  const result: RelinkPage = { sourceOffline: !await online(old.root), rows: [],
    next: originals.length > 50 ? originals[49]!.id : undefined };
  const actual = new Map<string, string | null>();
  for (const file of candidates) actual.set(file.id, await digest(dest.driver, file.path));
  for (const file of originals.slice(0, 50)) {
    const row: RelinkPage["rows"][number] = { id: file.id, path: file.path, changed: false,
      unavailable: !file.sha256 || !safePath(file.path), inUse: false, choices: [] };
    for (const copy of candidates) {
      const samePath = mapped(file.path) === copy.path;
      if (!samePath && (!file.sha256 || copy.sha256 !== file.sha256)) continue;
      const hash = actual.get(copy.id);
      if (!hash || hash !== copy.sha256) row.unavailable = true;
      if (samePath && hash && file.sha256 && file.sha256 !== hash) row.changed = true;
      if (hash && hash === copy.sha256 && hash === file.sha256 && file.format === copy.format && safePath(file.path)) {
        if (copy.inUse) { row.inUse = true; continue; }
        row.choices.push({ id: file.id, path: file.path, target: copy.id, destination: copy.path, sha256: hash });
      }
    }
    result.rows.push(row);
  }
  return c.json(result);
});

const group = (org: string, id: string) => and(eq(files.orgId, org), or(eq(files.id, id), eq(files.parentArchiveId, id)));
async function move(tx: Tx, org: string, id: string, library: string, path: string, mtime: number | null) {
  await tx.update(files).set({ storageSourceId: library, relativePath: path, updatedAt: new Date() }).where(group(org, id));
  await tx.update(files).set({ filename: posix.basename(path), mtimeMs: mtime }).where(and(eq(files.id, id), eq(files.orgId, org)));
}
async function recount(tx: Tx, org: string, ids: string[]) {
  await tx.update(sources).set({ fileCount: sql`(SELECT count(*) FROM file_entries f
    WHERE f.org_id = ${org} AND f.storage_source_id = storage_sources.id AND NOT f.relink_shadow)` })
    .where(and(eq(sources.orgId, org), inArray(sources.id, ids)));
}

relinkRoutes.post("/apply", async c => {
  const org = c.get("principal").orgId;
  const input = RelinkApplySchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Choose up to 50 verified matches." }, 400);
  const { choices, mapping: { from, to, oldFolder, newFolder } } = input.data;
  const ids = choices.flatMap(item => [item.id, item.target]);
  if (new Set(ids).size !== ids.length) return c.json({ error: "Use each copy only once." }, 400);
  await withOrgTx(org, async tx => {
    await library(tx, org, from);
    const dest = await library(tx, org, to);
    const current = await tx.select({ ...fields, inUse }).from(files).where(and(physical(org), visibleFile(), inArray(files.id, ids)))
      .orderBy(files.id).for("update");
    const byId = new Map(current.map(file => [file.id, file]));
    for (const item of choices) {
      const file = byId.get(item.id);
      const copy = byId.get(item.target);
      if (!file || !copy || copy.inUse || file.library !== from || copy.library !== to || file.path !== item.path ||
        copy.path !== item.destination || !file.path.startsWith(prefix(oldFolder)) || !copy.path.startsWith(prefix(newFolder)) ||
        file.format !== copy.format || file.sha256 !== item.sha256 || copy.sha256 !== item.sha256 ||
        await digest(dest.driver, copy.path) !== item.sha256) conflict();
      await tx.insert(links).values({ orgId: org, originalId: file.id, targetId: copy.id,
        originalLibrary: from, originalPath: file.path, originalMtime: file.mtime, sha256: item.sha256 });
      await tx.update(files).set({ relinkShadow: true }).where(group(org, copy.id));
      await move(tx, org, file.id, to, copy.path, copy.mtime);
    }
    await recount(tx, org, [from, to]);
  });
  return c.json({ linked: choices.length });
});

relinkRoutes.get("/", async c => {
  const org = c.get("principal").orgId;
  return c.json(await withOrgTx(org, tx => tx.select({ id: links.id, originalLibrary: links.originalLibrary,
    originalPath: links.originalPath, library: files.storageSourceId, path: files.relativePath, createdAt: links.createdAt })
    .from(links).innerJoin(files, and(eq(files.id, links.targetId), eq(files.orgId, org)))
    .where(eq(links.orgId, org)).orderBy(desc(links.createdAt))));
});

relinkRoutes.delete("/:id", async c => {
  const org = c.get("principal").orgId;
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid link." }, 400);
  await withOrgTx(org, async tx => {
    const [link] = await tx.select().from(links).where(and(eq(links.orgId, org), eq(links.id, id.data))).for("update");
    if (!link) conflict("This link is no longer available.");
    const pair = await tx.select(fields).from(files).where(and(physical(org), inArray(files.id, [link.originalId, link.targetId])))
      .orderBy(files.id).for("update");
    const file = pair.find(f => f.id === link.originalId);
    const copy = pair.find(f => f.id === link.targetId);
    if (!file || !copy || file.shadow || !copy.shadow || file.library !== copy.library || file.path !== copy.path ||
      file.sha256 !== link.sha256) conflict("The link changed. Undo any later move first.");
    const old = await library(tx, org, link.originalLibrary);
    const [occupied] = await tx.select({ id: files.id }).from(files).where(and(eq(files.orgId, org),
      eq(files.storageSourceId, link.originalLibrary), eq(files.relativePath, link.originalPath), eq(files.relinkShadow, false)));
    if (occupied) conflict("Another entry uses the original path.");
    // A move can leave the old path absent. Never point history at a replacement file.
    const exists = await lstat(old.driver.resolveConfinedPath(link.originalPath)).then(() => true,
      (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? false : conflict());
    if (exists && await digest(old.driver, link.originalPath) !== link.sha256) conflict("The original file changed.");
    await move(tx, org, file.id, link.originalLibrary, link.originalPath, link.originalMtime);
    await tx.update(files).set({ relinkShadow: false }).where(group(org, copy.id));
    await tx.delete(links).where(and(eq(links.orgId, org), eq(links.id, link.id)));
    await recount(tx, org, [file.library, link.originalLibrary]);
  });
  return c.json({ removed: true });
});
