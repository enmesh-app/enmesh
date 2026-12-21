import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { inspectPlateInputs } from "./plate-plans.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  EditPrintersSchema, ReviewPrinterJobSchema, WorkshopPreferencesSchema, inventoryKinds,
  type WorkshopBuild, type WorkshopJob, type WorkshopSnapshot,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  buildAttempts, namedBuilds, printerJobs as jobs, printerObservations as readings,
  platePlans, printQueueItems as queue, withOrgTx, workshopPreferences as views, workspacePrinters as printers,
} from "../db/index.js";
import { clearDispatch } from "./dispatch.js";
import { canManage } from "./printers.js";
import { workshopAlerts } from "./workshop-alerts.js";
import { maintenanceRoutes } from "./maintenance.js";

// A requeue creates another attempt with the same build and plate. Read the latest
// attempt rather than multiplying the rows on the queue or matching by filename.
export function queueBuild(table: typeof queue | typeof jobs) {
  // Keep the outer reference qualified even when Drizzle emits a single-table select.
  const id = table === queue ? sql`print_queue_items.id` : sql`printer_jobs.queue_id`;
  return sql<WorkshopBuild | null>`(
    SELECT json_build_object('modelSetId', a.model_set_id, 'buildId', a.build_id,
      'name', b.plan->>'name', 'plate', a.plate, 'queueId', a.queue_id)
    FROM build_attempts a JOIN named_builds b
      ON (a.org_id, a.model_set_id, a.build_id) = (b.org_id, b.model_set_id, b.id)
    WHERE a.org_id = ${table}.org_id AND a.queue_id = ${id}
    ORDER BY a.number DESC LIMIT 1
  )`;
}

const jobFields = {
  id: jobs.id, printerId: jobs.printerId, filename: jobs.filename, state: jobs.state, setup: jobs.setup,
  startedAt: jobs.startedAt, lastSeenAt: jobs.lastSeenAt, endedAt: jobs.endedAt, queueId: jobs.queueId,
  outcome: jobs.outcome, reviewedAt: jobs.reviewedAt, build: queueBuild(jobs),
};

function serialize(job: Omit<typeof jobs.$inferSelect, "confirmedPlan" | "orgId" | "deviceKey" | "observedLive"> & { build: WorkshopBuild | null }): WorkshopJob {
  return {
    ...job, startedAt: job.startedAt.toISOString(), lastSeenAt: job.lastSeenAt.toISOString(),
    endedAt: job.endedAt?.toISOString() ?? null, reviewedAt: job.reviewedAt?.toISOString() ?? null,
    build: job.build ?? undefined,
  };
}

export const workshopMonitor = new Hono<{ Variables: AppVariables }>();
workshopMonitor.use("*", requireAuth, bodyLimit({ maxSize: 64_000 }), async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const user = c.get("principal");
  if (user.authMethod === "api_key" && !hasRequiredScopes(user, ["read", "write"], "any")) {
    return c.json({ error: "Workspace read permission required." }, 403);
  }
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    if (!hasRequiredScopes(user, ["write"])) return c.json({ error: "Workspace write permission required." }, 403);
    if (c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return c.json({ error: "Send changes as JSON." }, 415);
    }
  }
  await next();
});

workshopMonitor.route("/", workshopAlerts);
workshopMonitor.route("/maintenance", maintenanceRoutes);

workshopMonitor.get("/", async c => {
  const principal = c.get("principal");
  const { orgId, userId } = principal;
  const snapshot = await withOrgTx(orgId, async tx => {
    const [saved] = await tx.select().from(views).where(and(eq(views.orgId, orgId), eq(views.userId, userId)));
    const machines = await tx.select({
      id: printers.id, name: printers.name, kind: printers.kind, profile: printers.workshop, servicePaused: printers.servicePaused,
      status: readings.status, polledAt: readings.polledAt, lastGood: readings.lastGood, lastGoodAt: readings.lastGoodAt,
      openJobs: sql<number>`(SELECT count(*)::int FROM printer_jobs j WHERE j.org_id = ${printers.orgId}
        AND j.printer_id = ${printers.id} AND j.reviewed_at IS NULL
        AND (j.state = 'uncertain' OR (j.observed_live AND j.state IN ('complete', 'cancelled', 'error'))))`,
    }).from(printers).leftJoin(readings, and(eq(readings.orgId, orgId), eq(readings.printerId, printers.id)))
      .where(and(eq(printers.orgId, orgId), eq(printers.disconnected, false), notInArray(printers.kind, [...inventoryKinds])))
      .orderBy(asc(printers.name), asc(printers.id));
    const results = await tx.selectDistinctOn([jobs.printerId, jobs.outcome], jobFields).from(jobs)
      .where(and(eq(jobs.orgId, orgId), inArray(jobs.outcome, ["done", "failed"])))
      .orderBy(jobs.printerId, jobs.outcome, desc(sql`coalesce(${jobs.endedAt}, ${jobs.lastSeenAt})`), desc(jobs.id));
    const last = new Map(results.map(job => [job.printerId + job.outcome, serialize(job)]));
    const unresolved = await tx.select({
      modelSetId: buildAttempts.modelSetId, buildId: buildAttempts.buildId, plate: buildAttempts.plate,
      queueId: buildAttempts.queueId, name: sql<string>`${namedBuilds.plan}->>'name'`,
    }).from(buildAttempts).innerJoin(namedBuilds, and(eq(namedBuilds.orgId, orgId),
      eq(namedBuilds.modelSetId, buildAttempts.modelSetId), eq(namedBuilds.id, buildAttempts.buildId)))
      .where(and(eq(buildAttempts.orgId, orgId), eq(buildAttempts.status, "unknown")))
      .orderBy(desc(buildAttempts.updatedAt));
    return {
      printers: machines.map(p => {
        const lastSuccess = last.get(p.id + "done");
        const failure = last.get(p.id + "failed");
        const lastFailure = failure && (!lastSuccess || (failure.endedAt ?? failure.lastSeenAt) > (lastSuccess.endedAt ?? lastSuccess.lastSeenAt)) ? failure : undefined;
        return { ...p, polledAt: p.polledAt?.toISOString(), lastGoodAt: p.lastGoodAt?.toISOString(), lastSuccess, lastFailure };
      }),
      preferences: saved?.preferences ?? { pins: [], views: [] }, unresolved,
    };
  });
  return c.json<WorkshopSnapshot>({ ...snapshot, canManage: await canManage(principal) });
});

workshopMonitor.put("/views", async c => {
  const { orgId, userId } = c.get("principal");
  const input = WorkshopPreferencesSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Review the pinned printers and saved views." }, 400);
  const preferences = input.data;
  await withOrgTx(orgId, tx => tx.insert(views).values({ orgId, userId, preferences })
    .onConflictDoUpdate({ target: [views.orgId, views.userId], set: { preferences } }));
  return c.json(preferences);
});

workshopMonitor.patch("/printers", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can edit printers." }, 403);
  const input = EditPrintersSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Review the selected printers and details." }, 400);
  const { ids, patch } = input.data;
  const { orgId } = principal;
  const updated = await withOrgTx(orgId, async tx => {
    const where = and(eq(printers.orgId, orgId), inArray(printers.id, ids), notInArray(printers.kind, [...inventoryKinds]));
    const rows = await tx.select({ id: printers.id }).from(printers).where(where).orderBy(printers.id).for("update");
    if (rows.length !== ids.length) return 0;
    await tx.update(printers).set({ workshop: sql`${printers.workshop} || ${JSON.stringify(patch)}::jsonb` }).where(where);
    return rows.length;
  });
  return updated ? c.json({ updated }) : c.json({ error: "Refresh the printer list." }, 404);
});

const page = z.object({ offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0) }).strict();
workshopMonitor.get("/printers/:id/jobs", async c => {
  const { orgId } = c.get("principal");
  const id = z.uuid().safeParse(c.req.param("id"));
  const input = page.safeParse(c.req.query());
  if (!id.success || !input.success) return c.json({ error: "Invalid history request." }, 400);
  const rows = await withOrgTx(orgId, tx => tx.select(jobFields).from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.printerId, id.data)))
    .orderBy(sql`(${jobs.reviewedAt} IS NULL AND (${jobs.state} = 'uncertain' OR
      (${jobs.observedLive} AND ${jobs.state} IN ('complete','cancelled','error')))) DESC`, desc(jobs.startedAt), desc(jobs.id))
    .limit(31).offset(input.data.offset));
  return c.json({ items: rows.slice(0, 30).map(serialize), hasMore: rows.length > 30 });
});

workshopMonitor.get("/printers/:id/jobs/:jobId", async c => {
  const { orgId } = c.get("principal");
  const ids = z.object({ id: z.uuid(), jobId: z.uuid() }).safeParse(c.req.param());
  if (!ids.success) return c.json({ error: "Invalid print." }, 400);
  const [job] = await withOrgTx(orgId, tx => tx.select(jobFields).from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.printerId, ids.data.id), eq(jobs.id, ids.data.jobId))));
  return job ? c.json(serialize(job)) : c.json({ error: "Print not found." }, 404);
});

// Only a maker's explicit choice can change the queue. Lock the observation
// and consume the current queue version in one transaction, including its build trigger.
workshopMonitor.post("/jobs/:id/review", async c => {
  const { orgId } = c.get("principal");
  const id = z.uuid().safeParse(c.req.param("id"));
  const input = ReviewPrinterJobSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Review the print outcome." }, 400);
  const { queueId, version, outcome, expectedLastSeenAt } = input.data;
  const result = await withOrgTx(orgId, async tx => {
    const where = and(eq(jobs.orgId, orgId), eq(jobs.id, id.data));
    const [job] = await tx.select().from(jobs).where(where).for("update");
    if (!job) return "missing";
    if (job.reviewedAt || job.lastSeenAt.toISOString() !== expectedLastSeenAt) return "stale";
    if (job.state === "printing" || job.state === "paused") return "stale";
    let confirmedPlan = null;
    if (input.data.plateVersion && queueId) {
      const [plate] = await tx.select().from(platePlans).where(and(eq(platePlans.orgId, orgId),
        eq(platePlans.queueId, queueId), eq(platePlans.version, input.data.plateVersion))).for("share");
      if (!plate?.evidence || plate.plan.printerId !== job.printerId) return "stale";
      // A service pause only prevents new work. This job is already over.
      const check = await inspectPlateInputs(tx, orgId, [plate], true);
      if (check(plate).reasons.length) return "stale";
      confirmedPlan = plate.plan;
    }
    if (queueId && version && outcome !== "ignored") {
      const [updated] = await tx.update(queue).set({
        status: outcome, completedCount: outcome === "done" ? 1 : 0, dispatchVersion: randomUUID(), ...clearDispatch,
      }).where(and(eq(queue.orgId, orgId), eq(queue.id, queueId), eq(queue.status, "printing"),
        eq(queue.quantity, 1), eq(queue.dispatchVersion, version),
        sql`(${queue.dispatchState} IS NULL OR (${queue.dispatchState} = 'started' AND ${queue.dispatchPrinterId} = ${job.printerId}))`
      )).returning({ id: queue.id });
      if (!updated) return "stale";
    }
    await tx.update(jobs).set({ outcome, confirmedPlan, queueId: queueId ?? null, reviewedAt: new Date() }).where(where);
    return "saved";
  });
  if (result === "missing") return c.json({ error: "Print not found." }, 404);
  if (result === "stale") return c.json({ error: "The print or queue changed. Refresh before recording a result." }, 409);
  return c.json({ id: id.data });
});
