import { createHash } from "node:crypto";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isInventoryKind, type InventoryKind } from "@enmesh/shared";
import { filaments, withOrgTx, workspacePrinters } from "../db/index.js";
import { readLan } from "./lan.js";
import type { PrinterConnection } from "./printers.js";

const text = z.string().trim().max(1024).nullish();
const pageSize = 100;
const maxSpools = 5000;
const spoolSchema = z.object({
  id: z.number().int().positive().max(2147483647),
  archived: z.boolean().optional(),
  remaining_weight: z.number().nullish(),
  filament: z.object({
    vendor: z.object({ name: text }).nullish(),
    material: text, name: text, color_hex: text, multi_color_hexes: text,
  }),
});
type Spool = z.infer<typeof spoolSchema>;

export async function readSpools({ orgId, origin, apiKey }: PrinterConnection, kind: InventoryKind = "spoolman") {
  const prefix = kind === "filaman" ? "/spoolman" : "";
  const signal = AbortSignal.timeout(15000);
  const spools = new Map<number, Spool>();
  let total: number | undefined;
  while (spools.size <= maxSpools && !signal.aborted) {
    const path = prefix + "/api/v1/spool?allow_archived=false&sort=id:asc&limit=" + pageSize + "&offset=" + spools.size;
    const reply = await readLan(orgId, origin, path, kind === "spoolman" && apiKey ? { "X-Api-Key": apiKey } : {}, true, signal);
    if (!reply.ok) return { error: reply.state } as const;
    const page = z.array(spoolSchema).max(pageSize).safeParse(reply.body);
    if (!page.success) break;
    // The FilaMan plugin always returns a count. A truncated response must not clear stock.
    if (kind === "filaman" && reply.total === undefined) break;
    if (reply.total !== undefined) {
      if (!/^\d+$/.test(reply.total)) break;
      const count = Number(reply.total);
      if (!Number.isSafeInteger(count) || count < 0 || count > maxSpools || (total != null && count !== total)) break;
      total = count;
    }
    for (const spool of page.data) {
      if (spools.has(spool.id) || spools.size >= maxSpools) return { error: "incomplete" } as const;
      const { name, material, vendor, color_hex, multi_color_hexes } = spool.filament;
      if (apiKey && [name, material, vendor?.name, color_hex, multi_color_hexes].some(value => value?.includes(apiKey))) {
        return { error: "incomplete" } as const;
      }
      spools.set(spool.id, spool);
    }
    if (total === spools.size || (total === undefined && !page.data.length)) {
      return { spools: [...spools.values()].filter(s => !s.archived) } as const;
    }
    if (!page.data.length || (total !== undefined && spools.size > total)) break;
  }
  return { error: "incomplete" } as const;
}

function spoolFields({ id, filament, remaining_weight }: Spool) {
  const color = (filament.color_hex || filament.multi_color_hexes?.split(",")[0] || "").replace(/^#/, "");
  return {
    spoolmanId: id, spoolmanMissing: false,
    brand: filament.vendor?.name?.slice(0, 100) || "Unknown",
    material: filament.material?.slice(0, 50) || "Unknown",
    colorName: filament.name?.slice(0, 100) || "Spool #" + id,
    colorHex: /^(?:[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color) ? "#" + color.slice(0, 6) : "#808080",
    remainingGrams: remaining_weight == null ? null : Math.max(0, remaining_weight),
  };
}

export function spoolmanSourceId(orgId: string, origin: string, kind: InventoryKind = "spoolman") {
  // Preserve existing Spoolman identities, including when a server changes providers.
  const identity = kind === "spoolman" ? [orgId, origin] : [orgId, origin, kind];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

// Only publish a complete snapshot. Preserve local IDs, history and assignments on every refresh.
export async function applySpools(connection: typeof workspacePrinters.$inferSelect, spools: Spool[]) {
  const { orgId, origin, id, kind } = connection;
  if (!isInventoryKind(kind)) return null;
  const source = spoolmanSourceId(orgId, origin, kind);
  return withOrgTx(orgId, async tx => {
    // Do not hold a transaction across network calls. Reject an older response
    // if another sync committed or the connection changed while we read pages.
    const [current] = await tx.update(workspacePrinters).set({
      syncRevision: connection.syncRevision + 1, lastSyncedAt: sql`clock_timestamp()`,
    })
      .where(and(
        eq(workspacePrinters.orgId, orgId), eq(workspacePrinters.id, id),
        eq(workspacePrinters.kind, kind), eq(workspacePrinters.origin, origin),
        eq(workspacePrinters.syncRevision, connection.syncRevision),
      )).returning({ id: workspacePrinters.id });
    if (!current) return null;
    // Keep the previous weight for comparison during the upsert. A repeat snapshot
    // must not invalidate a stock edit or create a new rule sample.
    await tx.update(filaments).set({ spoolmanMissing: true, remainingGrams: null, stockVersion: sql`gen_random_uuid()` })
      .where(and(eq(filaments.orgId, orgId), eq(filaments.spoolmanSource, source),
        eq(filaments.spoolmanMissing, false), notInArray(filaments.spoolmanId, spools.map(s => s.id))));
    for (let i = 0; i < spools.length; i += pageSize) {
      await tx.insert(filaments).values(spools.slice(i, i + pageSize).map(spool =>
        ({ orgId, inventoryProvider: kind, spoolmanSource: source, ...spoolFields(spool) }))).onConflictDoUpdate({
        target: [filaments.orgId, filaments.spoolmanSource, filaments.spoolmanId],
        set: {
          inventoryProvider: kind, brand: sql`excluded.brand`, material: sql`excluded.material`,
          colorName: sql`excluded.color_name`, colorHex: sql`excluded.color_hex`,
          stockVersion: sql`CASE WHEN ${filaments.spoolmanMissing} OR
            ${filaments.remainingGrams} IS DISTINCT FROM excluded.remaining_grams
            THEN excluded.stock_version ELSE ${filaments.stockVersion} END`,
          remainingGrams: sql`excluded.remaining_grams`, spoolmanMissing: false,
        },
      });
    }
    return { synced: spools.length };
  });
}
