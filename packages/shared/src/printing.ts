import { z } from "zod";

const id = z.string().uuid();
const optionalId = id.nullable().optional();
const notes = z.string().trim().max(2000).nullable().optional();
const weight = z.number().min(0).max(100_000).nullable().optional();
const quantity = z.number().int().min(1).max(10_000);

export const PrintQueueStatusSchema = z.enum(["queued", "printing", "done", "failed"]);
export type PrintQueueStatus = z.infer<typeof PrintQueueStatusSchema>;
export const PRINT_QUEUE_TRANSITIONS: Record<PrintQueueStatus, readonly PrintQueueStatus[]> = {
  queued: ["printing"],
  printing: ["queued", "done", "failed"],
  done: ["queued"],
  failed: ["queued"],
};

export const PrintBatchSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();
export type PrintBatchInput = z.infer<typeof PrintBatchSchema>;
export const CreatePrintQueueItemSchema = z.object({
  fileEntryId: optionalId,
  modelSetId: optionalId,
  batchId: optionalId,
  filamentId: optionalId,
  quantity,
  notes,
}).strict().refine(input => Boolean(input.fileEntryId) !== Boolean(input.modelSetId), {
  message: "Choose one file or Model Set.",
});
export const UpdatePrintQueueItemSchema = z.object({
  batchId: optionalId,
  filamentId: optionalId,
  quantity: quantity.optional(),
  completedCount: z.number().int().min(0).max(10_000).optional(),
  status: PrintQueueStatusSchema.optional(),
  expectedStatus: PrintQueueStatusSchema.optional(),
  notes,
}).strict().refine(input => Object.keys(input).some(key => key !== "expectedStatus"));
export type CreatePrintQueueItem = z.infer<typeof CreatePrintQueueItemSchema>;
export type UpdatePrintQueueItem = z.infer<typeof UpdatePrintQueueItemSchema>;

const slot = z.int().min(0).max(999);
const label = z.string().trim().min(1).max(100).nullable().optional();
export const SpoolLocationSchema = z.strictObject({
  printerId: z.uuid().toLowerCase(), feeder: z.string().trim().min(1).max(50),
  slot, tool: slot, backupFor: slot.nullable(),
}).refine(s => s.slot !== s.backupFor);
export type SpoolLocation = z.infer<typeof SpoolLocationSchema>;

const stock = z.strictObject({
  brand: z.string().trim().min(1).max(100),
  material: z.string().trim().min(1).max(50),
  colorName: z.string().trim().min(1).max(100),
  colorHex: z.string().regex(/^#[0-9a-f]{6}$/i),
  remainingGrams: weight,
  kind: z.enum(["spool", "bulk"]).optional(), storage: label, preset: label, tareGrams: weight,
  pricePerKg: z.number().min(0).max(1_000_000).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable().optional(),
  lowStockGrams: weight, shopping: z.boolean().optional(),
  dried: z.array(z.iso.date()).max(500).optional(),
});
const hasCurrency = (s: { pricePerKg?: number | null; currency?: string | null }) =>
  (s.pricePerKg == null) === (s.currency == null);
export const FilamentSchema = stock.refine(hasCurrency);
export const UpdateFilamentSchema = stock.partial().extend({
  expectedVersion: id.optional(),
  grossGrams: z.number().nonnegative().max(200_000).optional(),
}).refine(hasCurrency).refine(s => Object.keys(s).some(key => key !== "expectedVersion"))
  .refine(s => s.grossGrams === undefined || s.remainingGrams === undefined)
  .refine(s => (s.pricePerKg === undefined) === (s.currency === undefined));
export const MoveSpoolSchema = z.strictObject({
  expectedVersion: id, location: SpoolLocationSchema.nullable(), storage: label,
  swap: z.strictObject({ id, expectedVersion: id }).optional(),
}).refine(s => s.location ? !s.storage : !s.swap);
export type MoveSpool = z.infer<typeof MoveSpoolSchema>;
export type UpdateFilament = z.infer<typeof UpdateFilamentSchema>;
export type FilamentInput = z.infer<typeof FilamentSchema>;
export const PlateFilamentSlotSchema = z.object({
  fileEntryId: id,
  plateIndex: z.coerce.number().int().min(0).max(100_000),
  slotIndex: z.coerce.number().int().min(0).max(999),
}).strict();
export const PlateFilamentInputSchema = z.object({ filamentId: id.nullable() }).strict();

export const PrintRunStatusSchema = z.enum(["succeeded", "failed", "cancelled"]);
export const PrintRunFieldsSchema = z.object({
  status: PrintRunStatusSchema,
  filamentId: optionalId,
  filamentGrams: weight,
  durationSeconds: z.number().int().min(0).max(31_536_000).nullable().optional(),
  printerName: z.string().trim().max(120).nullable().optional(),
  notes,
});
export const CreatePrintRunSchema = PrintRunFieldsSchema.extend({
  modelSetId: optionalId,
  fileEntryId: optionalId,
}).strict().refine(input => Boolean(input.fileEntryId || input.modelSetId), {
  message: "Choose a file or Model Set.",
});
export const UpdatePrintRunSchema = PrintRunFieldsSchema.partial().strict()
  .refine(input => Object.keys(input).length > 0);
export const PrintHistoryQuerySchema = z.object({
  fileEntryId: id.optional(),
  modelSetId: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(30),
  offset: z.coerce.number().int().min(0).default(0),
}).strict().refine(input => !(input.fileEntryId && input.modelSetId));

export type CreatePrintRun = z.infer<typeof CreatePrintRunSchema>;
export type UpdatePrintRun = z.infer<typeof UpdatePrintRunSchema>;
export type PrintStats = { succeeded: number; failed: number; cancelled: number };

export const inventoryKinds = ["spoolman", "filaman"] as const;
export type InventoryKind = (typeof inventoryKinds)[number];
export function isInventoryKind(kind: string): kind is InventoryKind {
  return inventoryKinds.some(value => value === kind);
}

export const PrinterInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["moonraker", "prusalink", "bambu", "octoprint", ...inventoryKinds]),
  serial: z.string().regex(/^[a-zA-Z0-9]{6,32}$/).optional(),
  username: z.string().regex(/^[a-zA-Z0-9._@-]{1,80}$/).optional(),
  origin: z.string().max(300).url(),
  apiKey: z.string().min(1).max(512).regex(/^[!-~]+$/).optional(),
}).strict().refine(input => {
  if (input.username && (input.kind !== "prusalink" || !input.apiKey)) return false;
  if (input.kind === "bambu") return !!input.serial && !!input.apiKey;
  if (input.kind === "filaman" && input.apiKey) return false;
  return !input.serial;
});
export type PrinterInput = z.infer<typeof PrinterInputSchema>;
const jobAction = z.enum(["pause", "resume", "cancel"]);
const roleActions = z.array(z.enum(["upload", "start", ...jobAction.options])).max(5)
  .refine(actions => new Set(actions).size === actions.length && (!actions.includes("start") || actions.includes("upload")));
export const PrinterGrantsSchema = z.strictObject({ owner: roleActions, admin: roleActions });
export type PrinterGrants = z.infer<typeof PrinterGrantsSchema>;
export type PrinterAction = PrinterGrants["owner"][number];
export const JobCommandSchema = z.strictObject({
  version: id, action: jobAction, checkedAt: z.iso.datetime(), jobId: z.string().regex(/^(0|[1-9]\d{0,9})$/),
  state: z.enum(["printing", "paused"]), confirm: z.literal(true),
}).refine(({ action, state }) => action === "cancel" || (action === "pause" ? state === "printing" : state === "paused"));
export type JobCommand = z.infer<typeof JobCommandSchema>;
export type PrinterActionRecord = {
  id: string; action: PrinterAction; jobId: string | null; filename: string | null;
  requestedAt: string; finishedAt: string | null; recoverable: boolean;
  outcome: "pending" | "acknowledged" | "rejected" | "unknown" | "checked";
};
export type PrinterCheck = { status: PrinterStatus; checkedAt: string; version: string; history: PrinterActionRecord[] };
export type PrinterSummary = Pick<PrinterInput, "name" | "kind"> & {
  id: string; dispatchOrigin?: string; lastSyncedAt?: string | null;
  control?: {
    version: string; disconnected: boolean; supported: PrinterAction[]; allowed: PrinterAction[];
    enabled: boolean; grants?: PrinterGrants; origin?: string;
  };
};

const dispatchTarget = z.strictObject({
  queueItemId: id,
  version: id,
  printerVersion: id,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const DispatchPrintSchema = z.discriminatedUnion("confirmStart", [
  dispatchTarget.extend({ confirmStart: z.literal(true), bedReady: z.literal(true) }),
  dispatchTarget.extend({ confirmStart: z.literal(false), confirmUpload: z.literal(true) }),
]);
export type DispatchPrint = z.infer<typeof DispatchPrintSchema>;

export const ResolveDispatchSchema = z.object({
  version: id,
  outcome: z.enum(["started", "not_started"]),
  checkedAt: z.iso.datetime().optional(),
}).strict();
export type ResolveDispatch = z.infer<typeof ResolveDispatchSchema>;

export const MAX_DISPATCH_BYTES = 64 * 1024 * 1024;
export const DISPATCH_RECOVERY_MS = 120_000;
export type PrinterDirectory = {
  items: PrinterSummary[];
  setup?: {
    availableOrigins: string[];
    bambuOrigins: string[];
    spoolmanOrigins: string[];
    storageReady: boolean;
    canResolveDispatch?: boolean;
  };
};
export type PrinterStatus = {
  state: "ready" | "busy" | "attention" | "idle" | "printing" | "paused" | "complete" | "cancelled" | "error"
    | "starting" | "offline" | "blocked" | "unauthorized" | "unavailable" | "key_unreadable";
  filename?: string;
  progress?: number;
  layer?: number;
  totalLayers?: number;
  nozzleC?: number;
  bedC?: number;
  remainingSeconds?: number;
  jobId?: string;
  runout?: boolean;
};

export type PrinterHistoryEntry = {
  jobId: string;
  filename: string;
  state: "printing" | "paused" | "complete" | "cancelled" | "error" | "interrupted";
  startedAt: string;
  endedAt?: string;
};
