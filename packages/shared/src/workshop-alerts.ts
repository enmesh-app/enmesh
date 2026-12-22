import { z } from "zod";

export const alertKinds = ["paused", "runout", "error", "offline", "complete"] as const;
export const alertChannels = ["push", "email", "message", "webhook"] as const;
export type AlertKind = typeof alertKinds[number];
export type AlertChannel = typeof alertChannels[number];
const selections = {
  events: z.array(z.enum(alertKinds)).max(alertKinds.length).refine(values => values.length === new Set(values).size),
  channels: z.array(z.enum(alertChannels)).max(alertChannels.length).refine(values => values.length === new Set(values).size),
};
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const quietHours = z.strictObject({
  start: time, end: time, timeZone: z.string().min(1).max(80).refine(zone => {
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
  }),
}).refine(hours => hours.start !== hours.end);

export const AlertSettingsSchema = z.strictObject({
  defaults: z.strictObject(selections),
  rules: z.array(z.strictObject({
    scope: z.enum(["group", "printer"]), target: z.string().trim().min(1).max(80), ...selections,
  }).refine(rule => rule.scope !== "printer" || z.uuid().safeParse(rule.target).success)).max(500)
    .refine(rules => rules.length === new Set(rules.map(r => r.scope + "/" + r.target)).size),
  quiet: quietHours.nullable(),
});
export type AlertSettings = z.infer<typeof AlertSettingsSchema>;
export type AlertRule = AlertSettings["rules"][number];
export const defaultAlertSettings: AlertSettings = {
  defaults: { events: [...alertKinds], channels: [] }, rules: [], quiet: null,
};

export type TimelineKind = AlertKind | "started" | "resumed" | "reconnected" | "unknown";
export type PrinterEvent = {
  id: string; kind: TimelineKind; at: string; printerId: string; name: string;
  jobId: string | null; filename: string | null; incidentId: string | null;
};
export type PrinterIncident = {
  id: string; kind: AlertKind; openedAt: string; acknowledgedAt: string | null;
  mutedUntil: string | null; events: PrinterEvent[];
};
export type WorkshopAlerts = { settings: AlertSettings; incidents: PrinterIncident[] };
export const IncidentActionSchema = z.strictObject({ action: z.enum(["acknowledge", "mute", "unmute"]) });
export type IncidentAction = z.infer<typeof IncidentActionSchema>["action"];
