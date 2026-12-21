import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { alertKinds, type AlertKind, type PrinterStatus, type TimelineKind, type WorkshopProfile } from "@enmesh/shared";
import type { withOrgTx } from "../db/index.js";
import { alertRule, getAlertSettings, isQuiet } from "../integrations/alert-settings.js";
import { enqueueAlert } from "./alert-delivery.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Printer = { id: string; orgId: string; name: string; setup: WorkshopProfile };
type Previous = { activeJobId: string | null; status: PrinterStatus | null; lastGood: PrinterStatus | null };
type Change = { kind: TimelineKind; jobId: string | null; filename?: string | null };
export type JobEnding = { state: "complete" | "cancelled" | "error"; jobId: string; filename: string };

export function trustworthy(status: PrinterStatus) {
  return !["blocked", "unauthorized", "unavailable", "offline", "key_unreadable", "starting"].includes(status.state);
}

function changes(prior: Previous, status: PrinterStatus, activeJobId: string | null, endings: JobEnding[]) {
  // Reconcile late native history against the same print ID, never the filename.
  const events: Change[] = endings.map(entry => ({
    kind: entry.state === "complete" ? "complete" : "error", jobId: entry.jobId, filename: entry.filename,
  }));
  const old = { jobId: prior.activeJobId, filename: prior.lastGood?.filename };
  const current = { jobId: activeJobId, filename: status.filename ?? (activeJobId === old.jobId ? old.filename : null) };
  const ended = endings.some(entry => entry.jobId === old.jobId);
  if (!trustworthy(status)) {
    if (prior.status && trustworthy(prior.status)) events.push({ kind: "offline", ...old });
    return events;
  }
  if (prior.status && !trustworthy(prior.status) && prior.lastGood) {
    events.push({ kind: "reconnected", ...current });
  }
  const { state } = status;
  const last = prior.lastGood;
  const changed = old.jobId !== activeJobId;
  if (old.jobId && changed && !ended) {
    // An idle reading is not proof of completion. Keep the job open for review.
    const terminal = state === "complete" || state === "cancelled" || state === "error";
    const continued = prior.status && trustworthy(prior.status);
    const sameJob = (continued || Boolean(status.jobId && status.jobId === last?.jobId)) &&
      (!status.jobId || status.jobId === last?.jobId) &&
      (!status.filename || !old.filename || status.filename === old.filename);
    if (terminal && sameJob) {
      events.push({ kind: state === "complete" ? "complete" : "error", ...old });
    } else {
      events.push({ kind: "unknown", ...old });
    }
  }
  if (activeJobId && changed) events.push({ kind: "started", ...current });
  if (status.runout && (state === "printing" || state === "paused")) {
    if (changed || !last?.runout) events.push({ kind: "runout", ...current });
  } else if (state === "paused" && (changed || last?.state !== "paused")) {
    events.push({ kind: "paused", ...current });
  } else if (state === "printing" && !changed && last?.state === "paused") {
    events.push({ kind: "resumed", ...current });
  } else if ((state === "error" || state === "attention") && last?.state !== state &&
    !events.some(event => event.kind === "error")) {
    events.push({ kind: "error", ...(state === "attention" && old.jobId && !ended ? old : current) });
  }
  return events;
}

const labels: Record<AlertKind, string> = {
  complete: "Print finished", paused: "Print paused", runout: "Filament ran out",
  error: "Check the printer", offline: "Lost contact with the workshop",
};
const isAlert = (kind: TimelineKind): kind is AlertKind => alertKinds.some(item => item === kind);
const outageWindow = 60_000;

async function incident(tx: OrgTx, orgId: string, kind: AlertKind, at: Date) {
  if (kind === "offline") {
    // Poll workers may lose contact with several machines at the same time.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId}::text, 224))`);
    const { rows } = await tx.execute<{ id: string; opened: Date }>(sql`
      SELECT id, opened_at AS opened FROM printer_incidents
      WHERE org_id = ${orgId}::uuid AND kind = 'offline' AND acknowledged_at IS NULL
        AND opened_at > ${new Date(at.getTime() - outageWindow)}
      ORDER BY opened_at DESC LIMIT 1 FOR UPDATE`);
    if (rows[0]) return rows[0];
  }
  const { rows } = await tx.execute<{ id: string; opened: Date }>(sql`
    INSERT INTO printer_incidents (org_id, kind, opened_at)
    VALUES (${orgId}::uuid, ${kind}, ${at}) RETURNING id, opened_at AS opened`);
  return rows[0]!;
}

export async function recordPrinterEvents(tx: OrgTx, printer: Printer, prior: Previous, status: PrinterStatus,
  activeJobId: string | null, endings: JobEnding[], at: Date) {
  const events = changes(prior, status, activeJobId, endings);
  if (!events.length) return;
  const { orgId, id, setup } = printer;
  const settings = await getAlertSettings(tx, orgId);
  const rule = alertRule(settings, id, setup.group);
  const quietPrinter = ["off", "repair", "stored"].includes(setup.mode ?? "");
  // Events from one reading share a timestamp. Keep their observed order on replay.
  for (const [position, { kind, jobId, filename }] of events.entries()) {
    // The collector holds the observation lock. Each transition runs once.
    // A delayed history response can repeat a terminal state in a later poll.
    const key = jobId && (kind === "complete" || kind === "error" || kind === "started")
      ? kind + ":" + jobId : randomUUID();
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO printer_events (org_id, printer_id, kind, job_id, filename, happened_at, poll_order, event_key)
      VALUES (${orgId}::uuid, ${id}::uuid, ${kind}, ${jobId}::uuid, ${filename ?? null}, ${at}, ${position}, ${key})
      ON CONFLICT (org_id, printer_id, event_key) DO NOTHING RETURNING id`);
    if (!rows[0] || quietPrinter || !isAlert(kind) || !rule.events.includes(kind)) continue;
    const muted = await tx.execute(sql`
      SELECT 1 FROM printer_incidents i JOIN printer_events e ON i.org_id = e.org_id AND i.id = e.incident_id
        WHERE i.org_id = ${orgId}::uuid AND e.printer_id = ${id}::uuid AND i.kind = ${kind}
          AND e.job_id IS NOT DISTINCT FROM ${jobId}::uuid AND i.muted_until > ${at}
          AND i.acknowledged_at IS NULL LIMIT 1`);
    if (muted.rows.length) continue;
    const alert = await incident(tx, orgId, kind, at);
    await tx.execute(sql`UPDATE printer_events SET incident_id = ${alert.id}::uuid
      WHERE org_id = ${orgId}::uuid AND id = ${rows[0].id}::uuid`);
    if (!rule.channels.length || isQuiet(settings, at)) continue;
    const offline = kind === "offline";
    await enqueueAlert(tx, {
      orgId, incidentId: alert.id, channels: rule.channels, title: labels[kind],
      body: offline ? "Open Workshop to check the affected printers and prints."
        : [setup.nickname || printer.name, filename].filter(Boolean).join(" · "),
      notBefore: offline ? new Date(new Date(alert.opened).getTime() + outageWindow) : at,
    });
  }
}
