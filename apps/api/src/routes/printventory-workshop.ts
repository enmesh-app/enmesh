import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { inventoryKinds, isInventoryKind, parseSearchQuery, WorkshopImportSchema, type WorkshopRecord } from "@enmesh/shared";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { collections, filaments, printventoryWorkshop as records, withOrgTx, workspacePrinters } from "../db/index.js";
import { spoolmanSourceId } from "../integrations/spoolman.js";

// A changed balance is a new observation. Replaying the same one must never add stock.
function fingerprint(record: WorkshopRecord) {
  const fields = Object.entries(record).filter(([, v]) => v != null).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

// Mounted under the authenticated, size-limited catalog import router.
export const workshopImport = new Hono<{ Variables: AppVariables }>();
workshopImport.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  if (!hasRequiredScopes(c.get("principal"), ["write", "prints:write"], "any")) {
    return c.json({ error: "Workshop write permission required." }, 403);
  }
  await next();
});

workshopImport.get("/", async c => {
  const { orgId } = c.get("principal");
  return c.json(await withOrgTx(orgId, async tx => {
    const entries = await tx.select({
      id: records.id, record: records.record, createdAt: records.createdAt,
      link: sql<string | null>`coalesce(${records.printerId}, ${records.filamentId})`,
    }).from(records).where(eq(records.orgId, orgId)).orderBy(desc(records.createdAt), asc(records.id));
    const connections = await tx.select({ id: workspacePrinters.id, name: workspacePrinters.name,
      kind: workspacePrinters.kind, origin: workspacePrinters.origin })
      .from(workspacePrinters).where(eq(workspacePrinters.orgId, orgId));
    const printers = connections.filter(p => !isInventoryKind(p.kind));
    // Only expose the workspace label. Different servers can assign the same spool number.
    const inventory = new Map(connections.flatMap(p => isInventoryKind(p.kind)
      ? [[spoolmanSourceId(orgId, p.origin, p.kind), p.name] as const] : []));
    const spools = await tx.select({
      id: filaments.id, brand: filaments.brand, material: filaments.material, color: filaments.colorName,
      number: filaments.spoolmanId, source: filaments.spoolmanSource, missing: filaments.spoolmanMissing,
    }).from(filaments).where(eq(filaments.orgId, orgId));
    const names = await tx.select({ name: collections.name }).from(collections).where(eq(collections.orgId, orgId));
    return { entries, collections: names.map(row => row.name), targets: [
      ...printers.map(p => ({ id: p.id, label: `${p.name} · ${p.kind} · ${p.id.slice(0, 8)}`, kind: "printer" })),
      ...spools.map(s => ({
        id: s.id, kind: "spool", missing: s.missing,
        label: [s.brand, s.material, s.color, s.number == null ? "Local" :
          `${inventory.get(s.source ?? "") ?? "Disconnected inventory"} #${s.number}`, s.id.slice(0, 8)].join(" · "),
      })),
    ] };
  }));
});

workshopImport.post("/", async c => {
  const { orgId } = c.get("principal");
  const parsed = WorkshopImportSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Select 1 to 100 valid workshop records." }, 400);
  const result = await withOrgTx(orgId, async tx => {
    const spoolIds = new Set<string>();
    const printerIds = new Set<string>();
    for (const { record, link } of parsed.data) {
      if (link) (record.kind === "spool" ? spoolIds : printerIds).add(link);
    }
    const spools = await tx.select({ id: filaments.id }).from(filaments).where(and(eq(filaments.orgId, orgId),
      eq(filaments.spoolmanMissing, false), inArray(filaments.id, [...spoolIds]))).for("share");
    const printers = await tx.select({ id: workspacePrinters.id }).from(workspacePrinters).where(and(
      eq(workspacePrinters.orgId, orgId), notInArray(workspacePrinters.kind, [...inventoryKinds]),
      inArray(workspacePrinters.id, [...printerIds]))).for("share");
    if (spools.length !== spoolIds.size || printers.length !== printerIds.size) return null;

    // Serialize name checks and writes within this workspace. Never replace a maker's collection.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId}, 161))`);
    const existing = await tx.select({ name: collections.name }).from(collections).where(eq(collections.orgId, orgId));
    const names = new Set(existing.map(r => r.name.toLowerCase()));
    let added = 0;
    for (const { record, link } of parsed.data) {
      if (record.kind === "search" && names.has(record.name.toLowerCase())) continue;
      const [created] = await tx.insert(records).values({
        orgId, record, fingerprint: fingerprint(record),
        filamentId: record.kind === "spool" ? link : null,
        printerId: record.kind === "service" || record.kind === "reminder" ? link : null,
      }).onConflictDoNothing().returning({ id: records.id });
      if (!created) continue;
      if (record.kind === "search") {
        const [collection] = await tx.insert(collections).values({
          orgId, name: record.name, isSmart: true, filterAstJson: parseSearchQuery(record.query),
        }).returning({ id: collections.id });
        await tx.update(records).set({ collectionId: collection!.id })
          .where(and(eq(records.orgId, orgId), eq(records.id, created.id)));
        names.add(record.name.toLowerCase());
      }
      added++;
    }
    return { added, skipped: parsed.data.length - added };
  });
  return result ? c.json(result) : c.json({ error: "A selected printer or spool is unavailable. Review the links again." }, 409);
});

workshopImport.delete("/:id", async c => {
  const { orgId } = c.get("principal");
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid record ID." }, 400);
  const removed = await withOrgTx(orgId, async tx => {
    const [row] = await tx.delete(records).where(and(eq(records.orgId, orgId), eq(records.id, id.data))).returning();
    if (!row) return false;
    if (row.collectionId && row.record.kind === "search") {
      await tx.delete(collections).where(and(eq(collections.orgId, orgId), eq(collections.id, row.collectionId),
        eq(collections.name, row.record.name), eq(collections.isSmart, true), sql`${collections.description} IS NULL`,
        eq(collections.filterAstJson, parseSearchQuery(row.record.query))));
    }
    return true;
  });
  return c.json({ removed });
});
