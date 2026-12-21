import { sql } from "drizzle-orm";
import { materialTotals, type Attempt, type PlatePlan, type RunBase, type WorkshopProfile } from "@enmesh/shared";
import type { withOrgTx } from "../db/index.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Snapshot = Partial<Pick<RunBase, "filename" | "revision" | "printerId" | "printerName" | "material" | "plan" | "setup">> & {
  notes?: string | null; copies?: number;
};
type Timing = { startedAt: Date | null; endedAt: Date | null };
type AttemptRow = Pick<Attempt, "id" | "status" | "copies" | "outputs" | "usable" | "materials" | "plate"> &
  Timing & { createdAt: Date; snapshot: Snapshot | null };
type JobRow = Timing & {
  id: string; attemptId: string | null; queueRunId: string | null; printerId: string; printerName: string | null;
  startedAt: Date; filename: string | null; setup: WorkshopProfile; plan: PlatePlan | null; outcome: "done" | "failed";
};
type QueueRow = Timing & { id: string; startedAt: Date; outcome: RunBase["outcome"]; snapshot: Snapshot };
type ManualRow = {
  id: string; createdAt: Date; status: string; snapshot: Snapshot | null; printerName: string | null;
  filamentGrams: number | null; durationSeconds: number | null; notes: string | null;
};

// Preserve the elapsed time from one source. Do not pair a controller start
// with a queue completion that may have been entered days later.
function facts(snapshot: Snapshot | null, timing: Timing, job?: JobRow, copies = snapshot?.copies ?? 1) {
  const plan = job?.plan ?? (job && job.printerId !== snapshot?.printerId ? null : snapshot?.plan ?? null);
  const setup = job?.setup ?? snapshot?.setup ?? null;
  const { startedAt, endedAt } = job ?? timing;
  return {
    date: startedAt ? new Date(startedAt).toISOString() : "",
    endedAt: endedAt ? new Date(endedAt).toISOString() : null,
    seconds: startedAt && endedAt ? Math.max(0, Math.round((+new Date(endedAt) - +new Date(startedAt)) / 1000)) : null,
    printerId: job?.printerId ?? snapshot?.printerId ?? null,
    printerName: job?.printerName ?? snapshot?.printerName ?? null,
    filename: snapshot?.filename ?? job?.filename ?? null,
    revision: snapshot?.revision ?? job?.plan?.sourceSha256 ?? null,
    setup, plan, material: plan?.material || setup?.material || null,
    estimatedSeconds: plan?.minutes ? Math.round(plan.minutes * 60 * copies) : null,
    estimatedGrams: plan?.grams == null ? null : plan.grams * copies, usable: null, grams: null, wasteGrams: null, cost: null, currency: null,
  };
}

// Explicit links keep a controller review from counting the same attempt twice.
// A reviewed job survives when its linked attempt has been removed.
export async function readRuns(tx: OrgTx, orgId: string): Promise<RunBase[]> {
  const attempts = (await tx.execute<AttemptRow>(sql`
    SELECT a.id, a.created_at AS "createdAt", a.run_started_at AS "startedAt", a.run_ended_at AS "endedAt",
      a.status, a.copies, a.outputs, a.usable, a.materials, a.plate,
      coalesce(a.run_snapshot, jsonb_build_object('filename', f.filename)) AS snapshot
    FROM build_attempts a
    LEFT JOIN file_entries f ON f.org_id = a.org_id AND f.id = a.file_id AND a.run_snapshot IS NULL
    WHERE a.org_id = ${orgId}::uuid AND a.status NOT IN ('queued','printing')`)).rows;
  // Older reviews recorded the queue ID but not the attempt ID. Only use
  // the matching outcome on the attempt current at the time of that review.
  const jobs = (await tx.execute<JobRow>(sql`
    SELECT id, coalesce(attempt_id, CASE WHEN file_snapshot IS NULL AND queue_id IS NOT NULL THEN (
      SELECT a.id FROM build_attempts a
      WHERE a.org_id = j.org_id AND a.queue_id = j.queue_id AND a.status = j.outcome
        AND a.created_at <= j.reviewed_at AND NOT EXISTS (
          SELECT 1 FROM build_attempts later WHERE later.org_id = a.org_id AND later.queue_id = a.queue_id
            AND later.number > a.number AND later.created_at <= j.reviewed_at
        )
    ) END) AS "attemptId", queue_run_id AS "queueRunId", printer_id AS "printerId",
      coalesce(file_snapshot->>'printerName', (SELECT p.name FROM workspace_printers p
        WHERE p.org_id = j.org_id AND p.id = j.printer_id)) AS "printerName",
      started_at AS "startedAt", ended_at AS "endedAt",
      filename, setup, confirmed_plan AS plan, outcome
    FROM printer_jobs j WHERE org_id = ${orgId}::uuid AND reviewed_at IS NOT NULL AND outcome IN ('done','failed')`)).rows;
  const manual = (await tx.execute<ManualRow>(sql`
    SELECT r.id, r.created_at AS "createdAt", r.status,
      -- Legacy rows can use the linked names, never a current file digest.
      jsonb_build_object('filename', f.filename, 'material', s.material)
        || coalesce(r.run_snapshot, '{}'::jsonb) AS snapshot,
      r.printer_name AS "printerName", r.filament_grams AS "filamentGrams", r.duration_seconds AS "durationSeconds", r.notes
    FROM print_runs r
    LEFT JOIN file_entries f ON f.org_id = r.org_id AND f.id = r.file_entry_id
    LEFT JOIN filaments s ON s.org_id = r.org_id AND s.id = r.filament_id
    WHERE r.org_id = ${orgId}::uuid`)).rows;
  const queue = (await tx.execute<QueueRow>(sql`
    SELECT id, started_at AS "startedAt", ended_at AS "endedAt", outcome, snapshot
    FROM queue_runs WHERE org_id = ${orgId}::uuid AND outcome IS NOT NULL`)).rows;
  const linked = new Map<string, JobRow>();
  for (const job of jobs) {
    if (job.attemptId) linked.set("attempt:" + job.attemptId, job);
    if (job.queueRunId) linked.set("queue:" + job.queueRunId, job);
  }
  const consumed = new Set<string>();
  function linkedJob(key: string) {
    const job = linked.get(key);
    if (job) consumed.add(job.id);
    return job;
  }
  const result: RunBase[] = attempts.map(a => {
    const key = "attempt:" + a.id;
    const saved = facts(a.snapshot, a, linkedJob(key), a.copies);
    const totals = materialTotals([a]);
    const names = a.materials?.spools.map(s => s.name);
    return {
      ...saved, key, date: saved.date || new Date(a.createdAt).toISOString(),
      revision: saved.revision ?? a.outputs.find(o => o.digest)?.digest ?? null,
      material: names?.length ? [...new Set(names)].join(", ") : saved.material,
      outcome: a.status === "queued" || a.status === "printing" ? "unknown" : a.status,
      usable: totals.attempts ? totals.usable : null, originalNotes: a.plate,
      grams: totals.grams, wasteGrams: totals.wasteGrams, cost: totals.cost, currency: totals.currency,
    };
  });
  for (const r of queue) {
    const key = "queue:" + r.id;
    result.push({ ...facts(r.snapshot, r, linkedJob(key)), key, outcome: r.outcome, originalNotes: r.snapshot.notes ?? null });
  }
  for (const job of jobs) {
    if (consumed.has(job.id)) continue;
    result.push({ ...facts(null, job, job), key: "job:" + job.id, outcome: job.outcome, originalNotes: null });
  }
  for (const r of manual) result.push({
    key: "run:" + r.id, printerId: null, printerName: r.printerName,
    date: new Date(r.createdAt).toISOString(), filename: r.snapshot?.filename ?? null, revision: r.snapshot?.revision ?? null,
    material: r.snapshot?.material ?? null, outcome: r.status === "succeeded" ? "done" :
      r.status === "failed" ? "failed" : "cancelled",
    usable: null, setup: null, plan: null, originalNotes: r.notes,
    seconds: r.durationSeconds, estimatedSeconds: null,
    grams: r.filamentGrams, estimatedGrams: null, wasteGrams: null, cost: null, currency: null,
  });
  return result.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}
