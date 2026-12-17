import { randomUUID } from "node:crypto";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { IMPORT_BYTES, ImportApplySchema, ImportPreviewSchema } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { fileEntries as files, printventoryRecords as records, storageSources, withOrgTx } from "../db/index.js";
import { workshopImport } from "./printventory-workshop.js";
import { visibleFile } from "./file-visibility.js";

export const printventoryRoutes = new Hono<{ Variables: AppVariables }>();
printventoryRoutes.use("*", requireAuth, async (c, next) => {
  if (!hasRequiredScopes(c.get("principal"), ["write", "catalog:write"], "any")) {
    return c.json({ error: "Catalog write permission required." }, 403);
  }
  await next();
}, bodyLimit({ maxSize: IMPORT_BYTES }));

printventoryRoutes.route("/workshop", workshopImport);

const target = {
  id: files.id, path: files.relativePath, member: files.innerPath, size: files.sizeBytes, sha256: files.sha256,
};
function eligible(orgId: string, library: string) {
  return and(eq(files.orgId, orgId), eq(files.storageSourceId, library),
    visibleFile(), sql`${files.trashState} IS NULL AND NOT EXISTS (
      SELECT 1 FROM file_entries parent WHERE parent.id = ${files.parentArchiveId} AND parent.org_id = ${orgId}
        AND (parent.trash_state IS NOT NULL OR parent.nas_missing)
    )`);
}

printventoryRoutes.post("/preview", async c => {
  const { orgId } = c.get("principal");
  const parsed = ImportPreviewSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid library or paths." }, 400);
  const { library } = parsed.data;
  const identity = "hashes" in parsed.data ? inArray(files.sha256, parsed.data.hashes) : sql`EXISTS (
    SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(parsed.data.paths)}::jsonb) AS p(path text, member text)
    WHERE p.path = ${files.relativePath} AND p.member IS NOT DISTINCT FROM ${files.innerPath}
  )`;
  const matches = await withOrgTx(orgId, tx => tx.select({
    ...target, imported: sql<boolean>`${records.fileId} IS NOT NULL`,
  }).from(files).leftJoin(records, and(eq(records.orgId, orgId), eq(records.fileId, files.id)))
    .where(and(eligible(orgId, library), identity)).limit(2001));
  if (matches.length > 2000) return c.json({ error: "Too many duplicate matches. Narrow the library first." }, 400);
  return c.json(matches);
});

printventoryRoutes.post("/apply", async c => {
  const { orgId } = c.get("principal");
  const parsed = ImportApplySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid import records." }, 400);
  const { library, rows, format } = parsed.data;
  const batchId = randomUUID();
  const result = await withOrgTx(orgId, async tx => {
    const current = await tx.select(target).from(files).where(and(eligible(orgId, library),
      inArray(files.id, rows.map(row => row.id)))).orderBy(files.id).for("update");
    const byId = new Map(current.map(file => [file.id, file]));
    if (byId.size !== rows.length || rows.some(row => {
      const file = byId.get(row.id);
      return !file || file.path !== row.path || file.member !== row.member ||
        file.size !== row.size || file.sha256 !== row.sha256;
    })) return null;
    // One source snapshot per file. Replays and overlapping JSON/backup imports never append events.
    const added = await tx.insert(records).values(rows.map(({ id, record }) => ({
      orgId, fileId: id, batchId, format, record,
    }))).onConflictDoNothing().returning({ id: records.fileId });
    return { added: added.length, skipped: rows.length - added.length };
  });
  if (!result) return c.json({ error: "The library changed. Preview it again." }, 409);
  return c.json(result);
});

printventoryRoutes.get("/batches", async c => {
  const { orgId } = c.get("principal");
  const batches = await withOrgTx(orgId, tx => tx.select({
    id: records.batchId, date: records.createdAt, format: records.format,
    library: storageSources.name, count: count(),
  }).from(records).innerJoin(files, and(eq(files.id, records.fileId), eq(files.orgId, orgId)))
    .innerJoin(storageSources, and(eq(storageSources.id, files.storageSourceId), eq(storageSources.orgId, orgId)))
    .where(eq(records.orgId, orgId))
    .groupBy(records.batchId, records.createdAt, records.format, storageSources.name)
    .orderBy(desc(records.createdAt)));
  return c.json(batches);
});

printventoryRoutes.delete("/batches/:id", async c => {
  const { orgId } = c.get("principal");
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid import ID." }, 400);
  const removed = await withOrgTx(orgId, tx => tx.delete(records)
    .where(and(eq(records.orgId, orgId), eq(records.batchId, id.data))).returning({ id: records.fileId }));
  return c.json({ removed: removed.length });
});
