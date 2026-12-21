import { z } from "zod";
import { PlateLayoutSchema } from "./plate-layout.js";
import { WorkshopProfileSchema, type WorkshopProfile } from "./workshop.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/i).nullable();
const label = z.string().trim().max(120);
const amount = z.number().nonnegative().max(10_000_000).nullable();
export const PlateSetupSchema = z.strictObject({
  printerId: z.uuid().nullable(), nozzle: label, material: label, process: label, printerProfile: label,
  slicer: z.enum(["orcaslicer", "bambustudio", "prusaslicer", "cura"]).nullable(),
  costPerKg: amount,
  slots: z.array(z.strictObject({ slot: z.int().min(0).max(999), filamentId: z.uuid() })).max(64)
    .refine(slots => new Set(slots.map(s => s.slot)).size === slots.length),
});
const LayoutMatchSchema = z.strictObject({
  sourceId: z.uuid(), sourceSha256: digest, plateIndex: z.int().min(0).max(100_000),
  sliceId: z.uuid().nullable(), sliceSha256: digest, slicePlate: z.int().min(0).max(100_000).nullable(), layout: PlateLayoutSchema.nullable(),
});
export type LayoutMatch = z.infer<typeof LayoutMatchSchema>;

export function layoutMatch({ sourceId, sourceSha256, plateIndex, sliceId, sliceSha256, slicePlate, layout }: LayoutMatch): LayoutMatch {
  return { sourceId, sourceSha256, plateIndex, sliceId, sliceSha256, slicePlate, layout };
}

export const PlatePlanSchema = PlateSetupSchema.extend({
  ...LayoutMatchSchema.shape,
  minutes: z.number().positive().max(525_600).nullable(), grams: amount,
  hold: z.boolean(), startAfter: z.iso.datetime().nullable(), startBefore: z.iso.datetime().nullable(),
  prerequisite: z.uuid().nullable(),
}).refine(p => !p.startAfter || !p.startBefore || Date.parse(p.startAfter) < Date.parse(p.startBefore))
  .refine(p => p.sliceId !== null || p.sliceSha256 === null);
export type PlatePlan = z.infer<typeof PlatePlanSchema>;
export type PlateSetup = z.infer<typeof PlateSetupSchema>;
export type PlateSuccess = { printerId: string; setup: WorkshopProfile; endedAt: string; plan: PlatePlan | null };

export function plateSetup({ printerId, nozzle, material, process, printerProfile, slicer, costPerKg, slots }: PlateSetup): PlateSetup {
  return { printerId, nozzle, material, process, printerProfile, slicer, costPerKg, slots };
}

const SpoolFactSchema = z.strictObject({
  id: z.uuid(), material: z.string(), brand: z.string(), colorName: z.string(), colorHex: z.string(),
  remainingGrams: z.number().nullable(), spoolmanMissing: z.boolean(),
});
export const PlateEvidenceSchema = z.strictObject({
  profile: WorkshopProfileSchema.nullable(), spools: z.array(SpoolFactSchema).max(64),
  quantity: z.int().positive(), filamentId: z.uuid().nullable(),
});
export type PlateEvidence = z.infer<typeof PlateEvidenceSchema>;
export type PlateRecord = {
  id: string; version: string; queueId: string; plan: PlatePlan; reasons: string[]; reviewed: boolean;
  filename: string | null; plateName: string;
};
export type PlatePreset = { name: string; setup: PlateSetup };
export type PlateBoard = { items: PlateRecord[]; presets: PlatePreset[] };

export const SavePlateSchema = z.strictObject({
  layoutMatch: LayoutMatchSchema.optional(),
  queueId: z.uuid(), version: z.uuid().nullable(), plan: PlatePlanSchema, review: PlateEvidenceSchema.nullable(),
});
export const ChangeOrderSchema = z.strictObject({
  id: z.uuid(), version: z.uuid(), action: z.enum(["up", "down", "hold", "resume", "delete"]),
});
export const PresetSchema = z.strictObject({ name: label.min(1), setup: PlateSetupSchema.nullable() });

export function plateEvidence(plan: PlatePlan, queue: { quantity: number; filamentId: string | null },
  printers: {id: string; profile: WorkshopProfile}[],
  stock: (Omit<PlateEvidence["spools"][number], "spoolmanMissing"> & { spoolmanMissing?: boolean })[],
): PlateEvidence {
  const wanted = new Set(plan.slots.map(s => s.filamentId));
  const spools = stock.filter(s => wanted.has(s.id)).map(({ id, material, brand, colorHex, colorName, remainingGrams, spoolmanMissing }) =>
    ({ id, material, brand, colorHex, colorName, remainingGrams, spoolmanMissing: !!spoolmanMissing }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { profile: printers.find(p => p.id === plan.printerId)?.profile ?? null, spools,
    quantity: queue.quantity, filamentId: plan.slots.length ? null : queue.filamentId };
}

export function plateChoices(file: { plateCount: number | null; extractedMetaJson: {
  plates?: { index: number; name?: string }[]; gcode?: { plates: unknown[] };
} }) {
  const plates = file.extractedMetaJson.plates;
  if (plates?.length) return plates.map((p, i) => ({ index: p.index, name: p.name || `Plate ${i + 1}` }));
  const count = Math.min(1000, Math.max(1, file.plateCount ?? 0, file.extractedMetaJson.gcode?.plates.length ?? 0));
  return Array.from({ length: count }, (_, i) => ({ index: i, name: `Plate ${i + 1}` }));
}
