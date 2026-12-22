import { and, eq, inArray } from "drizzle-orm";
import { platePlans, printQueueItems, withOrgTx } from "../db/index.js";
import type { StockReservation } from "@enmesh/shared";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

// A reservation is a forecast. It never changes the inventory provider.
export async function getReservations(tx: Tx, orgId: string): Promise<Map<string, StockReservation[]>> {
  const rows = await tx.select({ plan: platePlans.plan, queueId: platePlans.queueId,
    sourceId: platePlans.sourceId, plateIndex: platePlans.plateIndex,
    quantity: printQueueItems.quantity, completedCount: printQueueItems.completedCount,
    status: printQueueItems.status, filamentId: printQueueItems.filamentId })
    .from(platePlans).innerJoin(printQueueItems, and(eq(platePlans.queueId, printQueueItems.id),
      eq(printQueueItems.orgId, orgId)))
    .where(and(eq(platePlans.orgId, orgId), inArray(printQueueItems.status, ["queued", "printing"])));
  const result = new Map<string, StockReservation[]>();
  for (const row of rows) {
    const units = Math.max(0, row.quantity - row.completedCount);
    if (!units) continue;
    const slots = row.plan.slots.length ? row.plan.slots : row.filamentId ?
      [{ slot: 0, filamentId: row.filamentId, grams: row.plan.grams }] : [];
    for (const slot of slots) {
      const split = slot.grams ?? (slots.length === 1 ? row.plan.grams : null);
      const entry = { queueId: row.queueId, sourceId: row.sourceId, plateIndex: row.plateIndex,
        grams: split === null ? null : split * units };
      result.set(slot.filamentId, [...(result.get(slot.filamentId) ?? []), entry]);
    }
  }
  const covered = new Set(rows.map(row => row.queueId));
  const unplanned = await tx.select({ id: printQueueItems.id, filamentId: printQueueItems.filamentId,
    quantity: printQueueItems.quantity, completedCount: printQueueItems.completedCount,
    fileEntryId: printQueueItems.fileEntryId })
    .from(printQueueItems).where(and(eq(printQueueItems.orgId, orgId),
      inArray(printQueueItems.status, ["queued", "printing"])));
  for (const row of unplanned) {
    if (covered.has(row.id) || !row.filamentId || row.quantity <= row.completedCount) continue;
    result.set(row.filamentId, [...(result.get(row.filamentId) ?? []),
      { queueId: row.id, sourceId: row.fileEntryId ?? row.id, plateIndex: 0, grams: null }]);
  }
  return result;
}
