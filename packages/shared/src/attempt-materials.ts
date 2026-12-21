import { z } from "zod";
import type { Attempt } from "./attempts.js";
import type { InventoryKind } from "./printing.js";

const reading = z.number().min(0).max(1_000_000).multipleOf(0.001).nullable();
const spool = z.strictObject({
  filamentId: z.uuid().toLowerCase().nullable(),
  name: z.string().trim().min(1).max(120).optional(),
  grams: reading,
  wasteGrams: reading.optional(),
  source: z.enum(["manual", "device"]).optional(),
  pricePerKg: reading,
}).refine(row => (row.filamentId === null) === (row.name !== undefined));

export const RecordMaterialsSchema = z.strictObject({
  attemptId: z.uuid(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable(),
  deductStock: z.boolean().optional(),
  expectedRevision: z.uuid().nullable().optional(),
  spools: z.array(spool).min(1).max(64),
}).refine(({ spools, currency }) =>
  spools.some(s => s.pricePerKg !== null) === (currency !== null) &&
  new Set(spools.map(s => s.filamentId ?? "manual:" + s.name!.toLowerCase())).size === spools.length &&
  spools.every(s => s.wasteGrams == null || (s.grams !== null && s.wasteGrams <= s.grams)));

export type RecordMaterials = z.infer<typeof RecordMaterialsSchema>;
export type AttemptMaterials = {
  currency: string | null;
  revision?: string;
  deductStock?: boolean;
  spools: (RecordMaterials["spools"][number] & { name: string; stockEpoch?: string | null })[];
};

export function spoolLabel(s: {
  id: string; material: string; brand: string; colorName: string; spoolmanId?: number | null;
  inventoryProvider?: InventoryKind | null;
}) {
  const provider = s.inventoryProvider === "filaman" ? "FilaMan" : "Spoolman";
  const ref = s.spoolmanId == null ? s.id.slice(0, 8) : provider + " #" + s.spoolmanId + " · " + s.id.slice(0, 8);
  return [s.brand, s.material, s.colorName, ref].join(" · ");
}

export function hasOutcome(row: Pick<Attempt, "status">) {
  return row.status === "done" || row.status === "partial" || row.status === "failed";
}

type Result = Pick<Attempt, "status" | "copies" | "outputs" | "usable" | "materials">;

// Average across all confirmed output in one build. Never round individual spools.
export function materialTotals(rows: Result[]) {
  const finished = rows.filter(hasOutcome);
  let usable = 0;
  let milligrams = 0;
  let wasteMilligrams = 0;
  let knownWaste = finished.length > 0;
  let cost = 0;
  let knownWeight = finished.length > 0;
  let knownCost = knownWeight;
  const currencies = new Set<string>();
  for (const row of finished) {
    if (row.status === "done") {
      for (const output of row.outputs) usable += output.quantity * row.copies;
    } else if (row.status === "partial") {
      for (const output of row.usable) usable += output.quantity;
    }
    if (!row.materials) {
      knownCost = knownWeight = knownWaste = false;
      continue;
    }
    if (row.materials.currency) currencies.add(row.materials.currency);
    for (const { grams, wasteGrams, pricePerKg } of row.materials.spools) {
      if (grams === null) {
        knownCost = knownWeight = knownWaste = false;
        continue;
      }
      const mg = Math.round(grams * 1000);
      milligrams += mg;
      if (wasteGrams === undefined || wasteGrams === null) knownWaste = false;
      else wasteMilligrams += Math.round(wasteGrams * 1000);
      if (pricePerKg === null) knownCost = false;
      else cost += mg * Math.round(pricePerKg * 1000);
    }
  }
  const total = knownCost && currencies.size === 1 ? cost / 1_000_000_000 : null;
  return {
    attempts: finished.length, usable, grams: knownWeight ? milligrams / 1000 : null,
    wasteGrams: knownWaste ? wasteMilligrams / 1000 : null,
    currency: currencies.size === 1 ? [...currencies][0]! : null, mixed: currencies.size > 1,
    cost: total, perPart: total !== null && usable ? total / usable : null,
  };
}
