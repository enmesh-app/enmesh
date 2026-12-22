import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PrinterStatus, PrinterHistoryEntry, WorkshopProfile } from "@enmesh/shared";
import { db, organizations, withOrgTx } from "../db/index.js";
import { allowedPrinterOrigins, printerAdapters } from "../integrations/printers.js";
import { approvedBambu } from "../integrations/lan.js";
import { savedKey } from "../routes/printers.js";
import { recordPrinterEvents, trustworthy, type JobEnding } from "./printer-alerts.js";

type DuePrinter = {
  id: string; orgId: string; origin: string; kind: "moonraker" | "prusalink" | "bambu" | "octoprint";
  username: string | null; serial: string | null; encryptedKey: string | null;
  lease: string; setup: WorkshopProfile; name: string;
};
type Observation = {
  activeJobId: string | null; lastGoodAt: Date | null; lastGood: PrinterStatus | null; status: PrinterStatus | null;
};

const intervalMs = 30_000;
let stopping = false;
let running = false;

function safeHistory(entry: PrinterHistoryEntry): boolean {
  return Boolean(entry.jobId && Number.isFinite(Date.parse(entry.startedAt)) &&
    (!entry.endedAt || Number.isFinite(Date.parse(entry.endedAt))));
}

function progressReset(last: PrinterStatus, current: PrinterStatus) {
  return (last.progress != null && current.progress != null && current.progress < last.progress) ||
    (last.layer != null && current.layer != null && current.layer < last.layer);
}

// A brief gap can interrupt one job on a device with no job IDs. Never link
// this evidence to a queue item, and split the observations if progress reset.
function continuousProgress(prior: Observation, current: PrinterStatus, at: Date) {
  const last = prior.lastGood;
  return prior.lastGoodAt && at.getTime() - new Date(prior.lastGoodAt).getTime() <= 3 * intervalMs &&
    last?.filename && last.filename === current.filename && last.progress != null && last.progress > 0 &&
    current.progress != null && !progressReset(last, current);
}

async function claim(orgId: string, limit: number): Promise<DuePrinter[]> {
  return withOrgTx(orgId, async tx => {
    await tx.execute(sql`
      INSERT INTO printer_observations (printer_id, org_id)
      SELECT id, org_id FROM workspace_printers
      WHERE org_id = ${orgId}::uuid AND NOT disconnected AND kind IN ('moonraker', 'prusalink', 'bambu', 'octoprint')
      ON CONFLICT (printer_id) DO NOTHING
    `);
    const { rows } = await tx.execute<DuePrinter>(sql`
      WITH due AS (
        SELECT o.printer_id FROM printer_observations o
        JOIN workspace_printers p ON p.id = o.printer_id AND p.org_id = o.org_id
        WHERE o.org_id = ${orgId}::uuid AND o.next_poll_at <= now()
          AND NOT p.disconnected AND p.kind IN ('moonraker', 'prusalink', 'bambu', 'octoprint')
        ORDER BY o.next_poll_at, o.printer_id
        FOR UPDATE OF o SKIP LOCKED LIMIT ${limit}
      )
      UPDATE printer_observations o SET
        lease = gen_random_uuid(), next_poll_at = now() + interval '90 seconds'
      FROM due, workspace_printers p
      WHERE o.printer_id = due.printer_id AND p.id = o.printer_id
      RETURNING p.id, p.org_id AS "orgId", p.name, p.origin, p.kind, p.username, p.serial,
        p.encrypted_key AS "encryptedKey", o.lease, p.workshop AS setup
    `);
    return rows;
  });
}

async function pollOne(row: DuePrinter) {
  const allowed = row.kind === "bambu" ? approvedBambu(row.orgId).has(row.origin)
    : allowedPrinterOrigins(row.orgId).includes(row.origin);
  const key = row.encryptedKey ? savedKey(row) : undefined;
  const adapter = printerAdapters[row.kind];
  const connection = { orgId: row.orgId, printerId: row.id, origin: row.origin, apiKey: key,
    username: row.username ?? undefined, serial: row.serial ?? undefined };
  const requestStartedAt = Date.now();
  const status: PrinterStatus = !allowed ? { state: "blocked" }
    : row.encryptedKey && !key ? { state: "key_unreadable" }
      : await adapter.status(connection).catch(() => ({ state: "unavailable" as const }));
  const history = allowed && (!row.encryptedKey || key) && "history" in adapter && adapter.history
    ? (await adapter.history(connection).catch(() => [] as PrinterHistoryEntry[])).slice(0, 20).filter(safeHistory) : [];
  const observedAt = new Date();
  await withOrgTx(row.orgId, async tx => {
    const { rows } = await tx.execute<Observation>(sql`
      SELECT active_job_id AS "activeJobId", last_good_at AS "lastGoodAt", last_good AS "lastGood", status
      FROM printer_observations WHERE org_id = ${row.orgId}::uuid
        AND printer_id = ${row.id}::uuid AND lease = ${row.lease}::uuid
      FOR UPDATE
    `);
    const prior = rows[0];
    if (!prior) return;
    let activeJobId = prior.activeJobId;
    const currentHistory = (status.state === "printing" || status.state === "paused") && status.filename
      ? history.filter(entry => ["printing", "paused"].includes(entry.state) &&
        entry.filename === status.filename && (!status.jobId || entry.jobId === status.jobId))
      : [];
    const currentNativeKey = currentHistory.length === 1
      ? "native:" + currentHistory[0]!.jobId + ":" + currentHistory[0]!.startedAt : null;
    // The native start can predate Hub's first sighting by hours. Upgrade the
    // provisional identity only when one history interval covers its readings
    // and has exactly one candidate, including jobs that have since gone idle.
    const intervals = history.filter(entry => entry.endedAt ||
      "native:" + entry.jobId + ":" + entry.startedAt === currentNativeKey).map(entry => ({
      key: "native:" + entry.jobId + ":" + entry.startedAt, filename: entry.filename,
      start_time: entry.startedAt, end_time: entry.endedAt ?? observedAt.toISOString(),
    }));
    if (intervals.length) {
      await tx.execute(sql`
        WITH candidates AS (
          SELECT p.id, h.key, h.start_time,
            count(*) OVER (PARTITION BY p.id) AS histories,
            count(*) OVER (PARTITION BY h.key) AS sightings
          FROM printer_jobs p
          JOIN jsonb_to_recordset(${JSON.stringify(intervals)}::jsonb)
            AS h(key text, filename text, start_time timestamptz, end_time timestamptz)
            ON h.filename = p.filename AND h.start_time <= p.started_at AND h.end_time >= p.last_seen_at
          WHERE p.org_id = ${row.orgId}::uuid AND p.printer_id = ${row.id}::uuid AND p.device_key LIKE 'poll:%'
        )
        UPDATE printer_jobs p SET device_key = c.key, started_at = c.start_time
        FROM candidates c
        WHERE p.id = c.id AND p.org_id = ${row.orgId}::uuid AND c.histories = 1 AND c.sightings = 1
          AND NOT EXISTS (SELECT 1 FROM printer_jobs n WHERE n.org_id = p.org_id
            AND n.printer_id = p.printer_id AND n.device_key = c.key)
      `);
    }
    // A first status can already be out of date when history returns. Only
    // consider a terminal event overlapping this request, never an old reprint.
    const endings = !currentHistory.length && (status.state === "printing" || status.state === "paused")
      ? history.filter(entry => entry.filename === status.filename && (!status.jobId || entry.jobId === status.jobId)
        && ["complete", "cancelled", "error"].includes(entry.state) && entry.endedAt
        && Date.parse(entry.startedAt) <= requestStartedAt && Date.parse(entry.endedAt) >= requestStartedAt
        && Date.parse(entry.endedAt) <= observedAt.getTime()) : [];
    let finishedBetweenReads = endings.length === 1 ? endings[0] : undefined;
    const observedEndings: JobEnding[] = [];
    for (const entry of history) {
      const deviceKey = "native:" + entry.jobId + ":" + entry.startedAt;
      // An in-progress history record can outlive the connection or disagree with the device.
      const live = entry.state === "printing" || entry.state === "paused";
      const seen = deviceKey === currentNativeKey || entry === finishedBetweenReads;
      const state = entry.state === "interrupted" || (live && deviceKey !== currentNativeKey)
        ? "uncertain" : live ? status.state : entry.state;
      const { rows: matched } = await tx.execute<{ id: string; state: string; live: boolean }>(sql`
        INSERT INTO printer_jobs (org_id, printer_id, device_key, filename, state,
          started_at, last_seen_at, ended_at, setup, observed_live)
        VALUES (${row.orgId}::uuid, ${row.id}::uuid, ${deviceKey}, ${entry.filename},
          ${state}, ${new Date(entry.startedAt)}, ${observedAt},
          ${entry.endedAt ? new Date(entry.endedAt) : null},
          ${seen ? JSON.stringify(row.setup) : "{}"}::jsonb, ${seen})
        ON CONFLICT (org_id, printer_id, device_key) DO UPDATE SET
          setup = CASE WHEN EXCLUDED.observed_live AND NOT printer_jobs.observed_live
            THEN EXCLUDED.setup ELSE printer_jobs.setup END,
          observed_live = printer_jobs.observed_live OR EXCLUDED.observed_live,
          state = CASE WHEN printer_jobs.state = 'uncertain' AND EXCLUDED.state IN
            ('complete','cancelled','error') THEN EXCLUDED.state
            WHEN printer_jobs.state IN ('complete','cancelled','error') THEN printer_jobs.state
            ELSE EXCLUDED.state END,
          last_seen_at = EXCLUDED.last_seen_at,
          ended_at = COALESCE(printer_jobs.ended_at, EXCLUDED.ended_at)
        WHERE (EXCLUDED.observed_live AND NOT printer_jobs.observed_live)
          OR (printer_jobs.state NOT IN ('complete','cancelled','error')
            AND printer_jobs.state IS DISTINCT FROM EXCLUDED.state)
          OR (printer_jobs.ended_at IS NULL AND EXCLUDED.ended_at IS NOT NULL)
        RETURNING id, state, observed_live AS live
      `);
      const job = matched[0];
      if (job?.live && (job.state === "complete" || job.state === "cancelled" || job.state === "error")) {
        observedEndings.push({ state: job.state, jobId: job.id, filename: entry.filename });
      }
      if (activeJobId === matched[0]?.id && ["complete", "cancelled", "error"].includes(state)) {
        // History was read after status. Do not create a new provisional job
        // from a now-superseded reading of the print that just ended.
        if (!currentHistory.length && (status.state === "printing" || status.state === "paused") &&
            status.filename === entry.filename) finishedBetweenReads = entry;
        activeJobId = null;
      }
    }
    if (!finishedBetweenReads && (status.state === "printing" || status.state === "paused")) {
      if (activeJobId && prior.status && !["printing", "paused"].includes(prior.status.state) && !status.jobId &&
        (currentNativeKey || !continuousProgress(prior, status, observedAt))) {
        activeJobId = null;
      }
      if (activeJobId) {
        const { rows: existing } = await tx.execute<{ deviceKey: string; filename: string | null; reviewed: boolean }>(sql`
          SELECT device_key AS "deviceKey", filename, reviewed_at IS NOT NULL AS reviewed FROM printer_jobs
          WHERE org_id = ${row.orgId}::uuid AND id = ${activeJobId}::uuid
        `);
        const changedName = existing[0]?.filename && status.filename && existing[0].filename !== status.filename;
        const changedId = status.jobId && existing[0] &&
          !existing[0].deviceKey.startsWith("current:" + status.jobId + ":") &&
          !existing[0].deviceKey.startsWith("native:" + status.jobId + ":");
        const changedNative = currentNativeKey && existing[0]?.deviceKey !== currentNativeKey;
        const reviewedDuringGap = existing[0]?.reviewed && !status.jobId && prior.status && !trustworthy(prior.status);
        const restarted = !status.jobId && !currentNativeKey && prior.status &&
          (prior.status.state === "printing" || prior.status.state === "paused") &&
          progressReset(prior.status, status);
        if (changedName || changedId || changedNative || reviewedDuringGap || restarted) {
          await tx.execute(sql`UPDATE printer_jobs SET state = 'uncertain'
            WHERE org_id = ${row.orgId}::uuid AND id = ${activeJobId}::uuid
              AND state IN ('printing', 'paused')`);
          activeJobId = null;
        }
      }
      if (!activeJobId && currentNativeKey) {
        const { rows: native } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM printer_jobs WHERE org_id = ${row.orgId}::uuid
            AND printer_id = ${row.id}::uuid AND device_key = ${currentNativeKey}
        `);
        activeJobId = native[0]?.id ?? null;
      }
      if (!activeJobId) {
        const localId = randomUUID();
        const deviceKey = status.jobId ? "current:" + status.jobId + ":" + observedAt.toISOString() : "poll:" + localId;
        const { rows: added } = await tx.execute<{ id: string }>(sql`
          INSERT INTO printer_jobs (id, org_id, printer_id, device_key, filename, state,
            started_at, last_seen_at, setup)
          VALUES (${localId}::uuid, ${row.orgId}::uuid, ${row.id}::uuid,
            ${deviceKey}, ${status.filename ?? null}, ${status.state},
            ${observedAt}, ${observedAt}, ${JSON.stringify(row.setup)}::jsonb)
          RETURNING id
        `);
        activeJobId = added[0]!.id;
      } else {
        await tx.execute(sql`UPDATE printer_jobs SET
          state = ${status.state}, last_seen_at = ${observedAt}, filename = COALESCE(filename, ${status.filename || null})
          WHERE org_id = ${row.orgId}::uuid AND id = ${activeJobId}::uuid
            AND state NOT IN ('complete', 'cancelled', 'error')`);
      }
    } else if (activeJobId) {
      // Neither an idle reading nor lost contact proves completion.
      await tx.execute(sql`UPDATE printer_jobs SET state = 'uncertain'
        WHERE org_id = ${row.orgId}::uuid AND id = ${activeJobId}::uuid
          AND state IN ('printing', 'paused')`);
      if (trustworthy(status)) activeJobId = null;
    }
    const effective: PrinterStatus = finishedBetweenReads && finishedBetweenReads.state !== "interrupted"
      ? { state: finishedBetweenReads.state } : status;
    await recordPrinterEvents(tx, row, prior, effective, activeJobId, observedEndings, observedAt);
    const json = JSON.stringify(effective);
    await tx.execute(sql`
      UPDATE printer_observations SET status = ${json}::jsonb,
        polled_at = ${observedAt}, active_job_id = ${activeJobId}::uuid,
        last_good = CASE WHEN ${trustworthy(status)} THEN ${json}::jsonb ELSE last_good END,
        last_good_at = CASE WHEN ${trustworthy(status)} THEN ${observedAt} ELSE last_good_at END,
        next_poll_at = ${new Date(observedAt.getTime() + intervalMs)}, lease = NULL
      WHERE org_id = ${row.orgId}::uuid AND printer_id = ${row.id}::uuid
        AND lease = ${row.lease}::uuid
    `);
  });
}

export async function pollPrinterObservations(orgId?: string) {
  if (running) return;
  running = true;
  try {
    const orgs = orgId ? [{ id: orgId }] : await db.select({ id: organizations.id }).from(organizations);
    for (const org of orgs) {
      if (stopping) break;
      for (let page = 0; page < 10 && !stopping; page++) {
        const due = await claim(org.id, 12);
        if (!due.length) break;
        for (let offset = 0; offset < due.length; offset += 4) {
          if (stopping) break;
          await Promise.all(due.slice(offset, offset + 4).map(row => pollOne(row).catch(() => {
            console.warn("[printer-observations] poll failed for a configured printer.");
          })));
        }
      }
    }
  } finally { running = false; }
}

export function startPrinterObservationQueue() {
  stopping = false;
  const timer = setInterval(() => {
    void pollPrinterObservations().catch(() =>
      console.warn("[printer-observations] cycle failed."));
  }, intervalMs);
  timer.unref();
  void pollPrinterObservations().catch(() =>
    console.warn("[printer-observations] initial cycle failed."));
  return () => { stopping = true; clearInterval(timer); };
}
