import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { DISPATCH_RECOVERY_MS, type PrinterAction, type PrinterActionRecord } from "@enmesh/shared";
import type { AuthPrincipal } from "../auth/middleware.js";
import { printerActions as actions, workspacePrinters as printers, type withOrgTx } from "../db/index.js";
import { dispatchAllowed } from "../integrations/lan.js";

export type Printer = typeof printers.$inferSelect;
type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

export function supportedActions(kind: Printer["kind"]): PrinterAction[] {
  // Only the PrusaLink job endpoints bind a command to a specific job ID.
  if (kind === "prusalink") return ["upload", "start", "pause", "resume", "cancel"];
  if (kind === "moonraker") return ["upload", "start"];
  return [];
}

export function canAct(printer: Printer, actor: AuthPrincipal, action: PrinterAction) {
  const { orgId, orgRole, authMethod } = actor;
  if (orgId !== printer.orgId || authMethod === "api_key" || (orgRole !== "owner" && orgRole !== "admin")) return false;
  const allowed = printer.controlGrants[orgRole];
  return !printer.disconnected && dispatchAllowed(orgId, printer.origin) && supportedActions(printer.kind).includes(action)
    && allowed.includes(action) && (action !== "start" || allowed.includes("upload"));
}

export async function unresolved(tx: Tx, printer: Printer) {
  const [row] = await tx.select().from(actions).where(and(eq(actions.orgId, printer.orgId),
    eq(actions.printerId, printer.id), isNull(actions.checkedAt), inArray(actions.outcome, ["pending", "unknown"])));
  return row;
}

// The caller locks the current printer row first. Commit the claim before any
// device write. A process crash then leaves a recoverable, exclusive request.
export async function beginAction(tx: Tx, printer: Printer, actor: AuthPrincipal, request: {
  id: string; action: PrinterAction; filename?: string; jobId?: string; queueId?: string;
}) {
  if (!canAct(printer, actor, request.action)) return false;
  const [created] = await tx.insert(actions).values({
    ...request, orgId: printer.orgId, printerId: printer.id, actorId: actor.userId,
    connectionVersion: printer.connectionVersion,
  }).onConflictDoNothing().returning({ id: actions.id });
  if (!created) return false;
  await tx.update(printers).set({ inspection: null }).where(and(eq(printers.orgId, printer.orgId), eq(printers.id, printer.id)));
  return true;
}

export async function finishAction(tx: Tx, orgId: string, id: string,
  outcome: Exclude<PrinterActionRecord["outcome"], "pending">, actorId?: string) {
  const match = and(eq(actions.id, id), eq(actions.orgId, orgId), isNull(actions.checkedAt));
  if (outcome === "checked") {
    // Preserve the original unacknowledged outcome alongside the manual check.
    await tx.update(actions).set({ checkedBy: actorId, checkedAt: new Date() })
      .where(and(match, inArray(actions.outcome, ["unknown", "pending"])));
  } else {
    await tx.update(actions).set({ outcome, finishedAt: new Date() }).where(and(match, eq(actions.outcome, "pending")));
  }
}

export function canRecheck(row: typeof actions.$inferSelect) {
  return !row.checkedAt && (row.outcome === "unknown" ||
    (row.outcome === "pending" && Date.now() - row.requestedAt.getTime() >= DISPATCH_RECOVERY_MS));
}

export async function actionHistory(tx: Tx, printer: Printer): Promise<PrinterActionRecord[]> {
  const rows = await tx.select().from(actions).where(and(eq(actions.orgId, printer.orgId), eq(actions.printerId, printer.id)))
    .orderBy(desc(actions.requestedAt)).limit(25);
  return rows.map(row => ({
    id: row.id, action: row.action, filename: row.filename, jobId: row.jobId,
    requestedAt: row.requestedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null,
    outcome: row.checkedAt ? "checked" : row.outcome, recoverable: canRecheck(row),
  }));
}
