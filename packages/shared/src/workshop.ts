import { z } from "zod";
import type { PrinterStatus, PrinterSummary } from "./printing.js";
import { DimensionsMmSchema } from "./schemas.js";

const label = z.string().trim().max(80);
export const WorkshopProfileSchema = z.object({
  nickname: label, group: label, location: label, firmware: label, nozzle: label,
  enclosure: label, material: label, project: label, notes: z.string().trim().max(500),
  bed: DimensionsMmSchema.refine(size => [size.x, size.y, size.z].every(v => Number.isFinite(v) && v > 0 && v <= 10_000)),
  hotend: label, printerProfile: label,
  formats: z.array(z.enum(["stl", "3mf", "gcode", "bgcode", "step", "obj"])).max(6),
  mode: z.enum(["normal", "experimental", "repair", "off", "stored"]),
  labels: z.array(label.min(1)).max(24),
}).partial().strict();
export type WorkshopProfile = z.infer<typeof WorkshopProfileSchema>;
export const EditPrintersSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  patch: WorkshopProfileSchema,
}).strict().refine(({ patch, ids }) => Object.keys(patch).length > 0 &&
  (ids.length === 1 || Object.keys(patch).every(k => k === "group" || k === "labels")));
export type EditPrinters = z.infer<typeof EditPrintersSchema>;

export const WorkshopFilterSchema = z.object({
  search: z.string().trim().max(150),
  mode: z.enum(["all", "attention", "active", "pinned", "experimental", "repair", "off", "stored"]),
}).strict();
export type WorkshopFilter = z.infer<typeof WorkshopFilterSchema>;
export const WorkshopPreferencesSchema = z.object({
  pins: z.array(z.uuid()).max(500),
  views: z.array(WorkshopFilterSchema.extend({ name: label.min(1) })).max(40),
}).strict();
export type WorkshopPreferences = z.infer<typeof WorkshopPreferencesSchema>;
export type WorkshopBuild = { modelSetId: string; buildId: string; name: string; plate: string; queueId: string };
export type WorkshopJob = {
  id: string;
  printerId: string;
  filename: string | null;
  state: "printing" | "paused" | "uncertain" | "complete" | "cancelled" | "error";
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  setup: WorkshopProfile;
  queueId: string | null;
  reviewedAt: string | null;
  outcome: "done" | "failed" | "ignored" | null;
  build?: WorkshopBuild;
};
export const ReviewPrinterJobSchema = z.object({
  outcome: z.enum(["done", "failed", "ignored"]),
  queueId: z.uuid().optional(),
  version: z.uuid().optional(),
  plateVersion: z.uuid().optional(),
  expectedLastSeenAt: z.iso.datetime(),
}).strict().refine(v => (!v.plateVersion || (v.queueId && v.outcome === "done")) && Boolean(v.queueId) === Boolean(v.version) && (!v.queueId || v.outcome !== "ignored"));
export type ReviewPrinterJob = z.infer<typeof ReviewPrinterJobSchema>;

export type WorkshopPrinter = Pick<PrinterSummary, "id" | "name" | "kind"> & {
  profile: WorkshopProfile;
  servicePaused?: boolean;
  status?: PrinterStatus | null;
  polledAt?: string | null;
  lastGoodAt?: string | null;
  lastGood?: PrinterStatus | null;
  openJobs?: number;
  lastSuccess?: WorkshopJob;
  lastFailure?: WorkshopJob;
};
export type WorkshopSnapshot = {
  printers: WorkshopPrinter[];
  preferences: WorkshopPreferences;
  unresolved: WorkshopBuild[];
  canManage: boolean;
};
