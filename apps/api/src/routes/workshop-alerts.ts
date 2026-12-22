import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { AlertSettingsSchema, IncidentActionSchema, type PrinterEvent, type PrinterIncident } from "@enmesh/shared";
import type { AppVariables } from "../auth/middleware.js";
import { withOrgTx } from "../db/index.js";
import { getAlertSettings } from "../integrations/alert-settings.js";
import { canManage } from "./printers.js";

// Mounted inside workshopMonitor after its authentication, scope and JSON checks.
export const workshopAlerts = new Hono<{ Variables: AppVariables }>();
type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

const eventFields = sql`e.id, e.kind, e.happened_at AS at, e.printer_id AS "printerId",
  coalesce(nullif(p.workshop->>'nickname', ''), p.name) AS name, e.job_id AS "jobId",
  e.filename, e.incident_id AS "incidentId"`;

async function incidents(tx: OrgTx, orgId: string, id?: string) {
  const { rows } = await tx.execute<PrinterIncident>(sql`
    WITH recent AS (
      SELECT i.* FROM printer_incidents i
      WHERE i.org_id = ${orgId}::uuid AND ${id ? sql`i.id = ${id}::uuid` : sql`i.acknowledged_at IS NULL`}
        AND EXISTS (SELECT 1 FROM printer_events e WHERE e.org_id = i.org_id AND e.incident_id = i.id)
      ORDER BY i.opened_at DESC, i.id LIMIT 100
    )
    SELECT i.id, i.kind, i.opened_at AS "openedAt", i.acknowledged_at AS "acknowledgedAt",
      i.muted_until AS "mutedUntil", detail.events
    FROM recent i CROSS JOIN LATERAL (
      SELECT jsonb_agg(ev ORDER BY ev.name, ev.at) AS events FROM (
        SELECT DISTINCT ON (e.printer_id, e.job_id) ${eventFields} FROM printer_events e
        JOIN workspace_printers p ON p.org_id = e.org_id AND p.id = e.printer_id
        WHERE e.org_id = i.org_id AND e.incident_id = i.id
        ORDER BY e.printer_id, e.job_id, e.happened_at DESC, e.poll_order DESC
      ) ev
    ) detail ORDER BY i.opened_at DESC, i.id`);
  return rows;
}

workshopAlerts.get("/alerts", async c => {
  const { orgId } = c.get("principal");
  return c.json(await withOrgTx(orgId, async tx => ({
    settings: await getAlertSettings(tx, orgId), incidents: await incidents(tx, orgId),
  })));
});

workshopAlerts.get("/alerts/:id", async c => {
  const { orgId } = c.get("principal");
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid alert." }, 400);
  const [item] = await withOrgTx(orgId, tx => incidents(tx, orgId, id.data));
  return item ? c.json(item) : c.json({ error: "Alert not found." }, 404);
});

workshopAlerts.put("/alerts/settings", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can set rules." }, 403);
  const input = AlertSettingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check your alert rules and quiet hours." }, 400);
  const { orgId } = principal;
  await withOrgTx(orgId, tx => tx.execute(sql`
    INSERT INTO printer_alert_settings (org_id, settings) VALUES (${orgId}::uuid, ${JSON.stringify(input.data)}::jsonb)
    ON CONFLICT (org_id) DO UPDATE SET settings = EXCLUDED.settings`));
  return c.json(input.data);
});

workshopAlerts.post("/alerts/:id", async c => {
  const { orgId } = c.get("principal");
  const id = z.uuid().safeParse(c.req.param("id"));
  const input = IncidentActionSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Invalid alert action." }, 400);
  const { action } = input.data;
  const change = action === "acknowledge" ? sql`acknowledged_at = now()`
    : action === "mute" ? sql`muted_until = now() + interval '1 hour'` : sql`muted_until = NULL`;
  const result = await withOrgTx(orgId, tx => tx.execute(sql`
    UPDATE printer_incidents SET ${change}
    WHERE org_id = ${orgId}::uuid AND id = ${id.data}::uuid AND acknowledged_at IS NULL RETURNING id`));
  return result.rows.length ? c.json({ saved: true }) : c.json({ error: "No open alert found." }, 404);
});

workshopAlerts.get("/printers/:id/timeline", async c => {
  const { orgId } = c.get("principal");
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid printer." }, 400);
  const { rows } = await withOrgTx(orgId, tx => tx.execute<PrinterEvent>(sql`
    SELECT ${eventFields} FROM printer_events e
    JOIN workspace_printers p ON p.org_id = e.org_id AND p.id = e.printer_id
    WHERE e.org_id = ${orgId}::uuid AND e.printer_id = ${id.data}::uuid
    ORDER BY e.happened_at DESC, e.poll_order DESC, e.id LIMIT 100`));
  return c.json({ items: rows });
});
