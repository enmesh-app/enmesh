import { sql } from "drizzle-orm";
import { defaultAlertSettings, type AlertSettings } from "@enmesh/shared";
import type { withOrgTx } from "../db/index.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

export async function getAlertSettings(tx: OrgTx, orgId: string) {
  const { rows } = await tx.execute<{ settings: AlertSettings }>(sql`
    SELECT settings FROM printer_alert_settings WHERE org_id = ${orgId}::uuid`);
  return rows[0]?.settings ?? defaultAlertSettings;
}

export function isQuiet({ quiet }: AlertSettings, at: Date) {
  if (!quiet) return false;
  const { start, end, timeZone } = quiet;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(at);
  return start < end ? start <= time && time < end : start <= time || time < end;
}

export function alertRule(settings: AlertSettings, printerId: string, group?: string) {
  return settings.rules.find(rule => rule.scope === "printer" && rule.target === printerId)
    ?? settings.rules.find(rule => rule.scope === "group" && rule.target === group)
    ?? settings.defaults;
}
