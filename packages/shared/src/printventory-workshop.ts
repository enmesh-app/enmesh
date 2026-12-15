import { z } from "zod";

const string = (max = 512) => z.string().trim().min(1).max(max).refine(v => !v.includes("\0"));
const field = string().nullish();
const amount = z.number().finite().nonnegative().nullish();

export const WorkshopRecordSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("search"), name: string(160), query: string(1000) }).strict(),
  z.object({
    kind: z.literal("part"), name: string(), category: field, unit: field,
    quantity: z.number().int().nonnegative(), lowStock: amount, notes: string(8192).nullish(),
  }).strict(),
  z.object({
    kind: z.literal("spool"), name: string(), vendor: field, material: field,
    remainingGrams: amount, pricePerKg: amount, lowStockGrams: amount, color: field,
    spoolmanId: z.number().int().positive().nullish(),
  }).strict(),
  z.object({
    kind: z.literal("service"), name: string(), printer: string(), date: string(128),
    type: field, description: string(8192).nullish(),
  }).strict(),
  z.object({
    kind: z.literal("reminder"), name: string(), printer: string(), date: string(128),
    type: field, description: string(8192).nullish(), status: field,
    intervalDays: z.number().int().nonnegative().nullish(), lastCompleted: field,
  }).strict(),
]);

export const WorkshopSelectionSchema = z.object({
  record: WorkshopRecordSchema,
  link: z.string().uuid().nullable(),
}).strict().refine(({ record, link }) => !link || !["search", "part"].includes(record.kind));
export const WorkshopImportSchema = z.array(WorkshopSelectionSchema).min(1).max(100);
export type WorkshopRecord = z.infer<typeof WorkshopRecordSchema>;
export type WorkshopSelection = z.infer<typeof WorkshopSelectionSchema>;
export type WorkshopDirectory = {
  targets: { id: string; label: string; missing?: boolean; kind: "printer" | "spool" }[];
  entries: { id: string; record: WorkshopRecord; link: string | null; createdAt: string }[];
  collections: string[];
};
