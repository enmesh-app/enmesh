import { and, eq, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ServiceLogSchema, ServiceScheduleSchema, serviceReasons, inventoryKinds, type MaintenanceBoard, type ServiceSchedule } from "@enmesh/shared";
import { withOrgTx, workspacePrinters } from "../db/index.js";
import { canManage } from "./printers.js";
import { readRuns } from "./run-history.js";
import type { AppVariables } from "../auth/middleware.js";

export const maintenanceRoutes = new Hono<{ Variables: AppVariables }>();
const id = z.uuid();
type Row = Record<string, unknown>;
const rows = <T extends Row>(result: { rows: T[] }) => result.rows;

maintenanceRoutes.get("/", async c => {
  const { orgId } = c.get("principal");
  const board = await withOrgTx(orgId, async tx => {
    const machines = await tx.select({ id: workspacePrinters.id, name: workspacePrinters.name,
        disconnected: workspacePrinters.disconnected, paused: workspacePrinters.servicePaused })
        .from(workspacePrinters).where(and(eq(workspacePrinters.orgId, orgId),
          notInArray(workspacePrinters.kind, [...inventoryKinds]))).orderBy(workspacePrinters.name, workspacePrinters.id);
    const rules = await tx.execute(sql`SELECT * FROM printer_service_schedules WHERE org_id = ${orgId}::uuid ORDER BY created_at DESC`);
    const history = await tx.execute(sql`SELECT * FROM printer_service_logs WHERE org_id = ${orgId}::uuid ORDER BY at DESC, id DESC`);
    const warnings = await tx.execute(sql`SELECT e.printer_id, i.kind, max(e.happened_at) AS at
        FROM printer_events e JOIN printer_incidents i ON i.org_id=e.org_id AND i.id=e.incident_id
        WHERE e.org_id=${orgId}::uuid AND i.acknowledged_at IS NULL
        GROUP BY e.printer_id, i.kind`);
    const runs = rows(rules).length ? await readRuns(tx, orgId) : [];
    const logs = rows(history).map(r => ({
      id: String(r.id), printerId: String(r.printer_id), scheduleId: r.schedule_id ? String(r.schedule_id) : null,
      kind: String(r.kind) as MaintenanceBoard["logs"][number]["kind"], at: new Date(r.at as Date).toISOString(),
      notes: String(r.notes), details: r.details as Record<string, string>,
      completed: (r.details as { completed?: string[] })?.completed ?? [],
      createdAt: new Date(r.created_at as Date).toISOString(),
    }));
    const schedules: ServiceSchedule[] = rows(rules).map(r => {
      const printerId = String(r.printer_id);
      const last = logs.find(log => log.scheduleId === String(r.id) && log.kind === "service");
      const since = last?.at ?? new Date(r.created_at as Date).toISOString();
      const relevant = runs.filter(run => run.printerId === printerId && (run.endedAt ?? run.date) > since &&
        ["done", "failed", "partial"].includes(run.outcome));
      const hours = relevant.reduce((sum, run) => sum + (run.seconds ?? 0) / 3600, 0);
      const grams = relevant.reduce((sum, run) => sum + (run.grams ?? 0), 0);
      const warning = rows(warnings).some(w => String(w.printer_id) === printerId &&
        w.kind === r.warning_kind && new Date(w.at as Date).toISOString() > since);
      const base = {
        id: String(r.id), printerId, name: String(r.name),
        intervalDays: r.interval_days === null ? null : Number(r.interval_days),
        printHours: r.print_hours === null ? null : Number(r.print_hours),
        materialGrams: r.material_grams === null ? null : Number(r.material_grams),
        warningKind: r.warning_kind as ServiceSchedule["warningKind"],
        checklist: r.checklist as string[], parts: r.parts as string[], consumables: r.consumables as string[],
        createdAt: new Date(r.created_at as Date).toISOString(), lastServiceAt: last?.at ?? null,
        hoursSinceService: hours, gramsSinceService: grams,
      };
      const reasons = serviceReasons(base, warning, new Date());
      return { ...base, due: reasons.length > 0, reasons };
    });
    return { printers: machines, schedules, logs, dueCount: schedules.filter(s => s.due).length };
  });
  return c.json(board);
});

maintenanceRoutes.post("/schedules", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can schedule service." }, 403);
  const input = ServiceScheduleSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check the service schedule." }, 400);
  const { orgId } = principal, v = input.data;
  const saved = await withOrgTx(orgId, async tx => {
    const [printer] = await tx.select({ id: workspacePrinters.id }).from(workspacePrinters)
      .where(and(eq(workspacePrinters.orgId, orgId), eq(workspacePrinters.id, v.printerId),
        notInArray(workspacePrinters.kind, [...inventoryKinds])));
    if (!printer) return null;
    const result = await tx.execute(sql`INSERT INTO printer_service_schedules
      (org_id,printer_id,name,interval_days,print_hours,material_grams,warning_kind,checklist,parts,consumables)
      VALUES (${orgId}::uuid,${v.printerId}::uuid,${v.name},${v.intervalDays},${v.printHours},
      ${v.materialGrams},${v.warningKind},${JSON.stringify(v.checklist)}::jsonb,
      ${JSON.stringify(v.parts)}::jsonb,${JSON.stringify(v.consumables)}::jsonb) RETURNING id`);
    return rows(result)[0];
  });
  return saved ? c.json({ id: saved.id }, 201) : c.json({ error: "Printer unavailable." }, 404);
});

maintenanceRoutes.post("/logs", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can record service." }, 403);
  const input = ServiceLogSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check the service log." }, 400);
  const { orgId } = principal, v = input.data;
  if (Date.parse(v.at) > Date.now()) return c.json({ error: "Service date is in the future." }, 400);
  const saved = await withOrgTx(orgId, async tx => {
    const [printer] = await tx.select({ id: workspacePrinters.id }).from(workspacePrinters)
      .where(and(eq(workspacePrinters.orgId, orgId), eq(workspacePrinters.id, v.printerId),
        notInArray(workspacePrinters.kind, [...inventoryKinds])));
    if (!printer) return "missing";
    if (v.scheduleId) {
      const match = await tx.execute(sql`SELECT checklist FROM printer_service_schedules
        WHERE org_id=${orgId}::uuid AND printer_id=${v.printerId}::uuid AND id=${v.scheduleId}::uuid FOR UPDATE`);
      const schedule = rows(match)[0];
      if (!schedule) return "missing";
      if (v.kind === "service" && (!(schedule.checklist as string[]).every(item => v.completed.includes(item)) ||
        v.completed.some(item => !(schedule.checklist as string[]).includes(item)))) return "incomplete";
    }
    const result = await tx.execute(sql`INSERT INTO printer_service_logs
      (org_id,printer_id,schedule_id,kind,at,notes,details)
      VALUES (${orgId}::uuid,${v.printerId}::uuid,${v.scheduleId}::uuid,${v.kind},${v.at}::timestamptz,
      ${v.notes},${JSON.stringify({ ...v.details, completed: v.completed })}::jsonb) RETURNING id`);
    return String(rows(result)[0]?.id);
  });
  if (saved === "missing") return c.json({ error: "Printer or schedule unavailable." }, 404);
  if (saved === "incomplete") return c.json({ error: "Finish the service checklist before logging completion." }, 409);
  return c.json({ id: saved }, 201);
});

maintenanceRoutes.put("/printers/:id/pause", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can pause assignments." }, 403);
  const printer = id.safeParse(c.req.param("id"));
  const input = z.strictObject({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!printer.success || !input.success) return c.json({ error: "Check the maintenance pause." }, 400);
  const { orgId } = principal;
  const saved = await withOrgTx(orgId, async tx => {
    // Dispatch claims this same row before reserving a queue entry. A request
    // already in flight can still start, so wait for its outcome before pausing.
    const where = and(eq(workspacePrinters.orgId, orgId), eq(workspacePrinters.id, printer.data),
      notInArray(workspacePrinters.kind, [...inventoryKinds]));
    const [machine] = await tx.select({ id: workspacePrinters.id }).from(workspacePrinters).where(where).for("update");
    if (!machine) return false;
    if (input.data.paused) {
      const pending = await tx.execute(sql`SELECT id FROM print_queue_items WHERE org_id=${orgId}::uuid
        AND dispatch_printer_id=${printer.data}::uuid AND dispatch_state IN ('sending','unknown') LIMIT 1`);
      if (pending.rows.length) return "pending";
    }
    await tx.update(workspacePrinters).set({ servicePaused: input.data.paused }).where(where);
    return true;
  });
  if (saved === "pending") return c.json({ error: "Check the pending printer request before pausing assignments." }, 409);
  return saved ? c.json({ paused: input.data.paused }) : c.json({ error: "Printer unavailable." }, 404);
});

maintenanceRoutes.delete("/schedules/:id", async c => {
  const principal = c.get("principal");
  if (!(await canManage(principal))) return c.json({ error: "Only an owner or admin can remove a schedule." }, 403);
  const parsed = id.safeParse(c.req.param("id"));
  if (!parsed.success) return c.json({ error: "Invalid schedule." }, 400);
  const { orgId } = principal;
  const deleted = await withOrgTx(orgId, async tx => {
    const found = await tx.execute(sql`SELECT id, name FROM printer_service_schedules
      WHERE org_id=${orgId}::uuid AND id=${parsed.data}::uuid FOR UPDATE`);
    const rule = rows(found)[0];
    if (!rule) return false;
    // Keep dated service history even after a reminder is removed.
    await tx.execute(sql`UPDATE printer_service_logs SET
      details = details || jsonb_build_object('removedSchedule', ${String(rule.name)}::text),
      schedule_id = NULL WHERE org_id=${orgId}::uuid AND schedule_id=${parsed.data}::uuid`);
    await tx.execute(sql`DELETE FROM printer_service_schedules
      WHERE org_id=${orgId}::uuid AND id=${parsed.data}::uuid`);
    return true;
  });
  return deleted ? c.json({ removed: true }) : c.json({ error: "Schedule unavailable." }, 404);
});
