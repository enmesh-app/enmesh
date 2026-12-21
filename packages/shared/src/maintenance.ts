import { z } from "zod";

const label = z.string().trim().min(1).max(120);
const list = z.array(label).max(30);
export const ServiceScheduleSchema = z.strictObject({
  printerId: z.uuid(), name: label,
  intervalDays: z.number().int().min(1).max(3650).nullable(),
  printHours: z.number().positive().max(1_000_000).nullable(),
  materialGrams: z.number().positive().max(1_000_000_000).nullable(),
  warningKind: z.enum(["paused", "runout", "error", "offline"]).nullable(),
  checklist: list, parts: list, consumables: list,
}).refine(v => v.intervalDays !== null || v.printHours !== null || v.materialGrams !== null || v.warningKind !== null);
export const ServiceLogSchema = z.strictObject({
  printerId: z.uuid(), scheduleId: z.uuid().nullable(),
  kind: z.enum(["service", "modification", "firmware", "nozzle", "tuning", "calibration", "note"]),
  at: z.iso.datetime(), notes: z.string().trim().min(1).max(2000),
  details: z.record(z.string().max(80), z.string().max(500)),
  completed: list,
}).refine(v => v.kind !== "service" || v.scheduleId !== null);
export type ServiceScheduleInput = z.infer<typeof ServiceScheduleSchema>;
export type ServiceLogInput = z.infer<typeof ServiceLogSchema>;
export type ServiceSchedule = ServiceScheduleInput & {
  id: string; createdAt: string; lastServiceAt: string | null;
  hoursSinceService: number; gramsSinceService: number; due: boolean; reasons: string[];
};
export type ServiceLog = ServiceLogInput & { id: string; createdAt: string };
export type MaintenanceBoard = {
  printers: { id: string; name: string; disconnected: boolean; paused: boolean }[];
  schedules: ServiceSchedule[]; logs: ServiceLog[]; dueCount: number;
};

// A schedule produces one reminder even when several service thresholds are due.
export function serviceReasons(rule: Pick<ServiceSchedule, "intervalDays" | "printHours" | "materialGrams" |
  "warningKind" | "lastServiceAt" | "createdAt" | "hoursSinceService" | "gramsSinceService">,
  warning: boolean, now: Date): string[] {
  const reasons: string[] = [];
  if (rule.intervalDays !== null &&
    now.getTime() - new Date(rule.lastServiceAt ?? rule.createdAt).getTime() >= rule.intervalDays * 86_400_000) {
    reasons.push("Service date");
  }
  if (rule.printHours !== null && rule.hoursSinceService >= rule.printHours) reasons.push("Print hours");
  if (rule.materialGrams !== null && rule.gramsSinceService >= rule.materialGrams) reasons.push("Material used");
  if (rule.warningKind !== null && warning) reasons.push("Device warning");
  return reasons;
}
