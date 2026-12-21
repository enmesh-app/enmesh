import { z } from "zod";
import { WorkshopProfileSchema } from "./workshop.js";

const id = z.uuid().transform((value) => value.toLowerCase());
const file = z.strictObject({ id, name: z.string().max(255), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const profile = z.strictObject({ id, source: id.optional(), name: z.string().max(120), workshop: WorkshopProfileSchema });
const spool = z.strictObject({
  id,
  brand: z.string().max(120),
  material: z.string().max(120),
  colorName: z.string().max(120),
  colorHex: z.string().max(32),
  remainingGrams: z.number().min(0).nullable(),
});
const queue = z.strictObject({
  id,
  fileId: id,
  spoolId: id.nullable(),
  quantity: z.number().int().min(1).max(10000),
  notes: z.string().max(2000).nullable(),
});
const run = z.strictObject({
  id,
  fileId: id.nullable(),
  snapshot: z.strictObject({
    filename: z.string().max(255).nullable(),
    revision: z.string().max(128).nullable(),
    material: z.string().max(200).nullable(),
  }).optional(),
  spoolId: id.nullable(),
  status: z.enum(["succeeded", "failed", "cancelled"]),
  createdAt: z.iso.datetime(),
  printerName: z.string().max(120).nullable(),
  filamentGrams: z.number().min(0).nullable(),
  durationSeconds: z.number().int().min(0).nullable(),
  notes: z.string().max(2000).nullable(),
});
const history = z.strictObject({
  id,
  source: id.optional(),
  kind: z.enum(["attempt", "job", "queue"]),
  date: z.iso.datetime(),
  outcome: z.enum(["done", "partial", "failed", "cancelled", "unknown"]),
  filename: z.string().max(255).nullable(),
  revision: z.string().max(128).nullable(),
  printerName: z.string().max(120).nullable(),
  // An attempt can join 64 labels. Inventory labels include the brand, material,
  // color, provider and spool identifiers as well as separators.
  material: z.string().max(64 * 512).nullable(),
  seconds: z.number().int().min(0).nullable(),
  grams: z.number().min(0).nullable(),
  notes: z.string().max(2000).nullable(),
  setup: WorkshopProfileSchema.nullable(),
});
export const WorkshopTransferSchema = z.strictObject({
  format: z.literal("enmesh-workshop"),
  version: z.literal(1),
  source: id,
  files: z.array(file).max(10000),
  profiles: z.array(profile).max(1000),
  spools: z.array(spool).max(10000),
  queue: z.array(queue).max(10000),
  runs: z.array(run).max(10000),
  history: z.array(history).max(10000).default([]),
});
export const WorkshopTransferRequestSchema = z.strictObject({ archive: WorkshopTransferSchema });
export type WorkshopTransfer = z.infer<typeof WorkshopTransferSchema>;
export type WorkshopTransferPreview = {
  items: {
    kind: "file" | "profile" | "spool" | "queue" | "run" | "history";
    sourceId: string;
    source?: string;
    status: "ready" | "already" | "blocked";
    reason: string;
    matchId?: string;
  }[];
  counts: { ready: number; already: number; blocked: number };
};
