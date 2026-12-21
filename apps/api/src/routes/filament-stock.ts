import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { MoveSpool, UpdateFilament } from "@enmesh/shared";
import { filaments as stock, withOrgTx, workspacePrinters as printers } from "../db/index.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const row = (orgId: string, id: string) => and(eq(stock.orgId, orgId), eq(stock.id, id));

export async function stockRows(tx: Tx, orgId: string) {
  const rows = await tx.select({ spool: stock, printerName: printers.name,
    disconnected: printers.disconnected, connection: printers.connectionVersion })
    .from(stock).leftJoin(printers, and(eq(printers.orgId, orgId),
      sql`${printers.id}::text = ${stock.location}->>'printerId'`))
    .where(eq(stock.orgId, orgId))
    .orderBy(asc(stock.material), asc(stock.brand), asc(stock.colorName), asc(stock.id));
  return rows.map(({ spool: { spoolmanSource, stockEpoch, locationVersion, ...spool }, printerName, disconnected, connection }) => ({
    ...spool, printerName, stale: !!spool.location && (!connection || !!disconnected || locationVersion !== connection),
  }));
}

export async function editStock(tx: Tx, orgId: string, id: string, input: UpdateFilament) {
  const { expectedVersion, grossGrams, ...patch } = input;
  const [before] = await tx.select().from(stock).where(row(orgId, id)).for("update");
  if (!before) return "missing";
  // A sync owns the spool identity and net weight. Local notes stay in Hub.
  if (before.spoolmanId != null && ["kind", "material", "brand", "colorName", "colorHex",
    "remainingGrams", "grossGrams"].some(k => k in input)) return "missing";
  if (expectedVersion && expectedVersion !== before.stockVersion) return "changed";
  if (before.location && (patch.kind === "bulk" || patch.storage)) return "loaded";
  if (grossGrams !== undefined) {
    const tare = patch.tareGrams === undefined ? before.tareGrams : patch.tareGrams;
    if (tare == null || grossGrams < tare || grossGrams - tare > 100_000) return "tare";
    patch.remainingGrams = Math.round((grossGrams - tare) * 1000) / 1000;
  }
  const [updated] = await tx.update(stock).set({ ...patch, stockVersion: randomUUID(),
    ...(patch.remainingGrams !== undefined ? { stockEpoch: randomUUID() } : {}) }).where(row(orgId, id)).returning();
  const { spoolmanSource, stockEpoch, locationVersion, ...result } = updated!;
  return result;
}

export async function moveSpool(tx: Tx, orgId: string, id: string, input: MoveSpool) {
  const { location, swap } = input;
  // Lock both machines in stable order. Recheck the spool versions under
  // their own locks before moving either one.
  const [initial] = swap ? await tx.select({ location: stock.location }).from(stock).where(row(orgId, id)) : [];
  const destinations = [location?.printerId, initial?.location?.printerId].filter((v): v is string => !!v);
  const machines = destinations.length ? await tx.select().from(printers).where(and(
    eq(printers.orgId, orgId), inArray(printers.id, destinations))).orderBy(printers.id).for("update") : [];
  const printer = machines.find(p => p.id === location?.printerId);
  if (location && (!printer || printer.disconnected || ["spoolman", "filaman"].includes(printer.kind))) return false;
  const locked = await tx.select().from(stock).where(and(eq(stock.orgId, orgId),
    inArray(stock.id, swap ? [id, swap.id] : [id]))).orderBy(stock.id).for("update");
  const spool = locked.find(s => s.id === id);
  if (!spool || spool.kind === "bulk" || spool.stockVersion !== input.expectedVersion ||
    (location && spool.spoolmanMissing)) return false;
  const [occupant] = location ? await tx.select({ id: stock.id }).from(stock).where(and(eq(stock.orgId, orgId),
    sql`${stock.location}->>'printerId' = ${location.printerId} AND
      lower(${stock.location}->>'feeder') = lower(${location.feeder}) AND
      ${stock.location}->>'slot' = ${String(location.slot)}`)) : [];
  if ((occupant?.id === id ? undefined : occupant?.id) !== swap?.id) return false;
  if (swap) {
    const previous = machines.find(p => p.id === spool.location?.printerId);
    if (spool.location && (!previous || previous.disconnected || previous.connectionVersion !== spool.locationVersion)) return false;
    const other = locked.find(s => s.id === swap.id);
    if (!other || other.stockVersion !== swap.expectedVersion || (spool.location && other.spoolmanMissing)) return false;
    await tx.update(stock).set({ location: null }).where(row(orgId, id));
    await tx.update(stock).set({ location: spool.location, storage: spool.storage,
      locationVersion: spool.locationVersion, stockVersion: randomUUID() }).where(row(orgId, other.id));
  }
  await tx.update(stock).set({ location, locationVersion: printer?.connectionVersion ?? null,
    storage: input.storage ?? null, stockVersion: randomUUID() }).where(row(orgId, id));
  return true;
}
