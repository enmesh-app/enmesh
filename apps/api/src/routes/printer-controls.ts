import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isInventoryKind, JobCommandSchema, type PrinterCheck, type PrinterStatus } from "@enmesh/shared";
import type { AppVariables } from "../auth/middleware.js";
import { printQueueItems as queue, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { printerAdapters } from "../integrations/printers.js";
import { controlPrusaJob } from "../integrations/prusalink.js";
import { actionHistory, beginAction, canAct, canRecheck, finishAction, unresolved, type Printer } from "./printer-actions.js";
import { savedKey } from "./printers.js";

const freshnessMs = 30_000;
const match = (orgId: string, id: string) => and(eq(printers.orgId, orgId), eq(printers.id, id), eq(printers.disconnected, false));
async function findPrinter(orgId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return;
  const [row] = await withOrgTx(orgId, tx => tx.select().from(printers).where(match(orgId, id)));
  if (row && !isInventoryKind(row.kind)) return row;
}
function connection(printer: Printer) {
  const apiKey = savedKey(printer);
  if (printer.encryptedKey && !apiKey) return;
  return { orgId: printer.orgId, printerId: printer.id, origin: printer.origin,
    username: printer.username ?? undefined, serial: printer.serial ?? undefined, apiKey };
}
async function read(printer: Printer): Promise<PrinterStatus> {
  const target = connection(printer);
  if (!target || isInventoryKind(printer.kind)) return { state: "key_unreadable" };
  return printerAdapters[printer.kind].status(target, true).catch(() => ({ state: "unavailable" as const }));
}

export const printerControls = new Hono<{ Variables: AppVariables }>();
printerControls.get("/:id/check", async c => {
  const { orgId, userId, orgRole, authMethod } = c.get("principal");
  if (authMethod === "api_key" || !["owner", "admin"].includes(orgRole)) return c.json({ error: "Sign in as a workspace owner or admin." }, 403);
  const printer = await findPrinter(orgId, c.req.param("id"));
  if (!printer) return c.json({ error: "Choose a connected printer." }, 404);
  const status = await read(printer);
  const checkedAt = new Date().toISOString();
  const history = await withOrgTx(orgId, async tx => {
    const [current] = await tx.select().from(printers).where(match(orgId, printer.id)).for("update");
    if (!current || current.connectionVersion !== printer.connectionVersion) return;
    // Never issue a check for a command while another request is unresolved.
    const pending = await unresolved(tx, current);
    const inspection = { userId, checkedAt, status, requestId: pending?.id };
    await tx.update(printers).set({ inspection }).where(match(orgId, printer.id));
    const records = await actionHistory(tx, current);
    if (pending?.action === "start") {
      const [claim] = await tx.select({ id: queue.id }).from(queue).where(and(eq(queue.orgId, orgId),
        eq(queue.dispatchPrinterId, printer.id), eq(queue.dispatchVersion, pending.id), inArray(queue.dispatchState, ["unknown", "sending"])));
      const record = records.find(r => r.id === pending.id);
      if (claim && record) record.recoverable = false; // Resolve the start in the queue.
    }
    return records;
  });
  if (!history) return c.json({ error: "Connection changed. Check the printer again." }, 409);
  return c.json<PrinterCheck>({ status, version: printer.connectionVersion, checkedAt, history });
});

printerControls.post("/:id/control", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const input = JobCommandSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Confirm the current job and action." }, 400);
  const { action, checkedAt, version, jobId, state } = input.data;
  const printer = await findPrinter(orgId, c.req.param("id"));
  if (!printer || printer.kind !== "prusalink" || !canAct(printer, principal, action)) {
    return c.json({ error: "This action is not enabled for this printer and role." }, 403);
  }
  // The browser can only echo a recent check issued by Hub to this operator.
  const valid = (row: Printer) => row.connectionVersion === version && row.inspection?.userId === principal.userId &&
    !row.inspection.requestId && row.inspection.checkedAt === checkedAt && row.inspection.status.jobId === jobId && row.inspection.status.state === state &&
    Date.now() >= Date.parse(checkedAt) && Date.now() - Date.parse(checkedAt) <= freshnessMs;
  if (!valid(printer)) return c.json({ error: "Check the current job again before sending a command." }, 409);
  const target = connection(printer);
  if (!target) return c.json({ error: "Check the saved printer key." }, 409);
  const current = await read(printer);
  if (current.jobId !== jobId || current.state !== state || current.filename !== printer.inspection?.status.filename) {
    return c.json({ error: "The job or state changed. Check the printer again." }, 409);
  }
  const id = randomUUID();
  const claimed = await withOrgTx(orgId, async tx => {
    const [locked] = await tx.select().from(printers).where(match(orgId, printer.id)).for("update");
    if (!locked || !valid(locked)) return false;
    const [busy] = await tx.select({ id: queue.id }).from(queue).where(and(eq(queue.orgId, orgId),
      eq(queue.dispatchPrinterId, printer.id), inArray(queue.dispatchState, ["sending", "unknown"])));
    if (busy) return false;
    return beginAction(tx, locked, principal, { id, action, jobId, filename: current.filename });
  });
  if (!claimed) return c.json({ error: "Check for a changed job or outstanding request." }, 409);
  const outcome = await controlPrusaJob(target, action, jobId, AbortSignal.timeout(8000)).catch(() => "unknown" as const);
  await withOrgTx(orgId, tx => finishAction(tx, orgId, id, outcome));
  if (outcome === "unknown") return c.json({ error: "No acknowledgment. Inspect the printer and check the request before continuing." }, 502);
  if (outcome === "rejected") return c.json({ error: "The command was rejected. Check access and current job." }, 409);
  return c.json({ id });
});

const recheck = z.strictObject({ requestId: z.uuid(), version: z.uuid(), checkedAt: z.iso.datetime(), confirm: z.literal(true) });
printerControls.post("/:id/reconcile", async c => {
  const { orgId, userId, authMethod } = c.get("principal");
  if (authMethod === "api_key") return c.json({ error: "Sign in to check a printer request." }, 403);
  const input = recheck.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Inspect the printer first." }, 400);
  const { requestId, version, checkedAt } = input.data;
  const printer = await findPrinter(orgId, c.req.param("id"));
  if (!printer || printer.connectionVersion !== version) return c.json({ error: "Connection changed." }, 409);
  const request = await withOrgTx(orgId, tx => unresolved(tx, printer));
  if (!request || request.id !== requestId || !canRecheck(request)) return c.json({ error: "No request to check yet." }, 409);
  const inspection = printer.inspection;
  if (!inspection || inspection.userId !== userId || inspection.requestId !== requestId ||
    inspection.checkedAt !== checkedAt || Date.now() - Date.parse(checkedAt) > freshnessMs) {
    return c.json({ error: "Check the current job again before resolving this request." }, 409);
  }
  const status = await read(printer);
  const active = status.state === "printing" || status.state === "paused";
  const differentJob = active && request.jobId != null && (status.jobId !== request.jobId ||
    (request.filename != null && status.filename !== request.filename));
  if (differentJob || inspection.status.jobId !== status.jobId || inspection.status.state !== status.state ||
    inspection.status.filename !== status.filename) {
    return c.json({ error: "The job changed. Inspect the current job again." }, 409);
  }
  if (!["idle", "ready", "printing", "paused", "complete", "cancelled"].includes(status.state)) {
    return c.json({ error: "Cannot read a clear printer state. The request stays open." }, 409);
  }
  const cleared = await withOrgTx(orgId, async tx => {
    const [locked] = await tx.select().from(printers).where(match(orgId, printer.id)).for("update");
    if (!locked || locked.connectionVersion !== version || locked.inspection?.checkedAt !== checkedAt ||
      locked.inspection.userId !== userId || Date.now() - Date.parse(checkedAt) > freshnessMs) return false;
    const open = await unresolved(tx, locked);
    if (!open || open.id !== requestId || !canRecheck(open)) return false;
    const waiting = and(eq(queue.orgId, orgId), eq(queue.dispatchPrinterId, printer.id),
      eq(queue.dispatchVersion, requestId), inArray(queue.dispatchState, ["unknown", "sending"]));
    const [claim] = await tx.select({ id: queue.id }).from(queue).where(waiting).for("update");
    if (claim) {
      if (open.action !== "upload") return false;
      await tx.update(queue).set({ dispatchState: null, dispatchAt: null, dispatchPrinterId: null,
        dispatchPrinterName: null, dispatchVersion: randomUUID() }).where(waiting);
    }
    await finishAction(tx, orgId, requestId, "checked", userId);
    return true;
  });
  return cleared ? c.json({ id: requestId }) : c.json({ error: "Check the request in the queue." }, 409);
});
