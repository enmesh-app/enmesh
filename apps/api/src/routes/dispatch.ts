import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { isInventoryKind, DISPATCH_RECOVERY_MS, MAX_DISPATCH_BYTES, type DispatchPrint, type ResolveDispatch } from "@enmesh/shared";
import { fileEntries, printQueueItems as queue, printerActions as actions, storageSources, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { dispatchAllowed } from "../integrations/lan.js";
import { dispatchFilename, type StartResult } from "../integrations/dispatch.js";
import { printerAdapters } from "../integrations/printers.js";
import { collectStreamToBuffer, createStorageDriver, LocalStorageDriver } from "../storage/index.js";
import { availableBytes } from "./file-visibility.js";
import { beginAction, canAct, finishAction } from "./printer-actions.js";
import type { AuthPrincipal } from "../auth/middleware.js";
import { savedKey } from "./printers.js";

type File = typeof fileEntries.$inferSelect;
type Printer = typeof printers.$inferSelect;
type Candidate = Pick<File, "category" | "filename" | "sha256" | "sizeBytes" | "parentArchiveId" | "innerPath" | "trashState">;

export function dispatchDigest(file: Candidate) {
  return file.category === "gcode" && /\.gcode$/i.test(file.filename) && !file.parentArchiveId && !file.innerPath &&
    !file.trashState && file.sizeBytes > 0 && file.sizeBytes <= MAX_DISPATCH_BYTES &&
    file.sha256 && /^[a-f0-9]{64}$/.test(file.sha256) ? file.sha256 : null;
}

export const clearDispatch = {
  dispatchState: null, dispatchAt: null, dispatchPrinterId: null, dispatchPrinterName: null,
};

function resultFields(result: StartResult, attempt?: string) {
  const dispatchVersion = result === "unknown" ? attempt ?? randomUUID() : randomUUID();
  if (result === "not_started") return { ...clearDispatch, dispatchVersion };
  return { dispatchVersion, dispatchState: result, status: result === "started" ? "printing" : "queued" };
}

// A lost acknowledgement is not a failure to start. Only an operator can
// release the claim. Allow recovery after a process crash, past the send deadline.
export async function resolveDispatch(orgId: string, id: string, input: ResolveDispatch, principal: AuthPrincipal) {
  if (!principal || principal.authMethod === "api_key" || principal.orgId !== orgId) return;
  const [claimed] = await withOrgTx(orgId, tx => tx.select().from(queue).where(and(
    eq(queue.orgId, orgId), eq(queue.id, id), eq(queue.dispatchVersion, input.version),
    or(eq(queue.dispatchState, "unknown"), and(eq(queue.dispatchState, "sending"),
      lt(queue.dispatchAt, new Date(Date.now() - DISPATCH_RECOVERY_MS)))))));
  if (!claimed?.dispatchPrinterId) return;
  const [recorded] = await withOrgTx(orgId, tx => tx.select({ action: actions.action }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.id, input.version))));
  if (recorded?.action === "upload") return;
  // A lost response needs a newer device observation before anyone releases the claim.
  const [latest] = await withOrgTx(orgId, tx => tx.select().from(printers).where(and(
    eq(printers.orgId, orgId), eq(printers.id, claimed.dispatchPrinterId!))));
  if (!latest || !["owner", "admin"].includes(principal.orgRole)) return;
  const adapter = !isInventoryKind(latest.kind) ? printerAdapters[latest.kind] : undefined;
  if (!adapter || latest.disconnected || !dispatchAllowed(orgId, latest.origin) ||
    latest.encryptedKey !== null && !savedKey(latest)) return;
  const currentStatus = await adapter.status({ orgId, origin: latest.origin, apiKey: savedKey(latest),
    username: latest.username ?? undefined, serial: latest.serial ?? undefined }, true).catch(() => ({ state: "unavailable" as const }));
  const active = currentStatus.state === "printing" || currentStatus.state === "paused";
  const stopped = ["idle", "ready", "complete", "cancelled"].includes(currentStatus.state);
  if (input.outcome === "started" ? !active : !stopped) return;
  if (active && recorded && currentStatus.filename !== dispatchFilename(claimed.dispatchVersion)) return;
  const [updated] = await withOrgTx(orgId, async tx => {
    const [sameDevice] = await tx.select({ inspection: printers.inspection }).from(printers).where(and(
      eq(printers.orgId, orgId), eq(printers.id, latest.id),
      eq(printers.connectionVersion, latest.connectionVersion), eq(printers.origin, latest.origin),
      eq(printers.disconnected, false))).for("share");
    if (!sameDevice) return [];
    // Older uploads used a random name unrelated to the queue version. Require
    // an operator to identify the active job and compare a second live read.
    if (active && (!recorded || input.checkedAt)) {
      const check = sameDevice.inspection;
      const age = Date.now() - Date.parse(input.checkedAt ?? "");
      if (!check || !input.checkedAt || check.checkedAt !== input.checkedAt || check.userId !== principal.userId ||
        age < 0 || age > 30_000 || check.status.state !== currentStatus.state ||
        (!currentStatus.filename && !currentStatus.jobId) ||
        check.status.jobId !== currentStatus.jobId || check.status.filename !== currentStatus.filename) return [];
    }
    const rows = await tx.update(queue).set(resultFields(input.outcome))
      .where(and(eq(queue.orgId, orgId), eq(queue.id, id), eq(queue.dispatchVersion, input.version),
      or(eq(queue.dispatchState, "unknown"), and(eq(queue.dispatchState, "sending"),
        lt(queue.dispatchAt, new Date(Date.now() - DISPATCH_RECOVERY_MS))))))
      .returning({ id: queue.id });
    if (rows[0]) await finishAction(tx, orgId, input.version, "checked", principal.userId);
    return rows;
  });
  return updated;
}

async function claim(printer: Printer, input: DispatchPrint, attempt: string, principal: AuthPrincipal) {
  const { orgId } = printer;
  return withOrgTx(orgId, async tx => {
    // Lock in printer order first. The unique index also guards across API instances.
    const [connection] = await tx.select().from(printers)
      .where(and(eq(printers.orgId, orgId), eq(printers.id, printer.id))).for("update");
    if (!connection || connection.origin !== printer.origin || connection.kind !== printer.kind ||
      connection.connectionVersion !== input.printerVersion || connection.disconnected || connection.servicePaused ||
      !canAct(connection, principal, input.confirmStart ? "start" : "upload")) return;
    const [active] = await tx.select({ id: queue.id }).from(queue)
      .where(and(eq(queue.orgId, orgId), eq(queue.dispatchPrinterId, printer.id), isNotNull(queue.dispatchState)));
    if (active) return;
    const [item] = await tx.select().from(queue).where(and(
      eq(queue.orgId, orgId), eq(queue.id, input.queueItemId), eq(queue.dispatchVersion, input.version),
      eq(queue.status, "queued"), isNull(queue.dispatchState), eq(queue.quantity, 1), eq(queue.completedCount, 0),
    )).for("update");
    if (!item?.fileEntryId || item.modelSetId) return;
    const [target] = await tx.select({ file: fileEntries, source: storageSources }).from(fileEntries)
      .innerJoin(storageSources, and(eq(storageSources.orgId, orgId), eq(storageSources.id, fileEntries.storageSourceId)))
      .where(and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, item.fileEntryId), availableBytes()));
    if (!target || dispatchDigest(target.file) !== input.sha256) return;
    const granted = await beginAction(tx, connection, principal, {
      id: attempt, action: input.confirmStart ? "start" : "upload", filename: target.file.filename,
      queueId: item.id,
    });
    if (!granted) return;
    await tx.update(queue).set({
      dispatchVersion: attempt, dispatchState: "sending", dispatchAt: new Date(),
      dispatchPrinterId: printer.id, dispatchPrinterName: printer.name,
    }).where(and(eq(queue.orgId, orgId), eq(queue.id, item.id)));
    return target;
  });
}

async function readVerified(file: File, source: typeof storageSources.$inferSelect, signal: AbortSignal) {
  const driver = createStorageDriver(source);
  if (driver instanceof LocalStorageDriver) await driver.assertConfinedFile(file.relativePath);
  const stream = await driver.readStream(file.relativePath);
  const stop = () => stream.destroy(new Error("Print file read timed out."));
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) { stream.destroy(); return; }
    const bytes = await collectStreamToBuffer(stream, file.sizeBytes);
    if (bytes.length !== file.sizeBytes || bytes.includes(0)) return;
    if (createHash("sha256").update(bytes).digest("hex") === file.sha256) return bytes;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function dispatchPrint(printer: Printer, apiKey: string | undefined, input: DispatchPrint, principal: AuthPrincipal) {
  const { orgId, origin, kind } = printer;
  if (!principal || principal.authMethod === "api_key" || principal.orgId !== orgId ||
    !canAct(printer, principal, input.confirmStart ? "start" : "upload")) {
    return { error: "Enable this action for this printer and role first.", code: 403 } as const;
  }
  const adapter = !isInventoryKind(kind) ? printerAdapters[kind] : undefined;
  if (!adapter?.dispatch || !dispatchAllowed(orgId, origin)) {
    return { error: "This printer does not allow direct printing.", code: 403 } as const;
  }
  const connection = { orgId, origin, apiKey, username: printer.username ?? undefined };
  const ready = async () => {
    const { state } = await adapter.status(connection, true);
    return state === "idle" || state === "complete" || (kind === "prusalink" && state === "ready");
  };
  const attempt = randomUUID();
  const signal = AbortSignal.timeout(60_000);
  const target = await claim(printer, input, attempt, principal);
  if (!target) return { error: "The printer or queue item is unavailable. Refresh the queue.", code: 409 } as const;

  const current = and(eq(queue.orgId, orgId), eq(queue.id, input.queueItemId),
    eq(queue.dispatchVersion, attempt), eq(queue.dispatchState, "sending"));
  const dispatch = adapter.dispatch;
  let message = "Hub could not verify the file. Refresh the catalog before printing.";
  let physicalRequest = false;
  let startRequested = false;
  let uploaded = false;
  async function send(file: File, source: typeof storageSources.$inferSelect): Promise<StartResult> {
    const bytes = await readVerified(file, source, signal);
    if (!bytes) return "not_started";
    message = "The printer is not ready. Hub sent no start request.";
    if (!await ready()) return "not_started";
    message = "Hub could not confirm the upload. Hub sent no start request.";
    physicalRequest = true;
    const remote = await dispatch.upload(connection, bytes, input.sha256, signal, attempt);
    if (!remote) return "unknown";
    uploaded = true;
    if (!input.confirmStart) return "not_started";

    message = "The printer or file changed. Hub sent no start request.";
    if (!await ready()) return "not_started";
    const [valid] = await withOrgTx(orgId, tx => tx.select({ id: queue.id }).from(queue)
      .innerJoin(fileEntries, and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, queue.fileEntryId)))
      .where(and(current, eq(fileEntries.sha256, input.sha256), availableBytes())));
    if (!valid || signal.aborted || !dispatchAllowed(orgId, origin)) return "not_started";
    const [stillAllowed] = await withOrgTx(orgId, tx => tx.select().from(printers).where(and(
      eq(printers.orgId, orgId), eq(printers.id, printer.id), eq(printers.connectionVersion, input.printerVersion))));
    if (!stillAllowed || stillAllowed.servicePaused || !canAct(stillAllowed, principal, "start")) return "not_started";

    // From this point, transport failure can mean that the printer started.
    startRequested = true;
    message = "The printer rejected the start request.";
    return dispatch.start(connection, remote, signal);
  }

  const outcome = await send(target.file, target.source).catch(() => physicalRequest ? "unknown" as const : "not_started" as const);
  const uncertainUpload = outcome === "unknown" && !startRequested;
  await withOrgTx(orgId, async tx => {
    const fields = uncertainUpload ? resultFields("not_started") : resultFields(outcome, attempt);
    const rows = await tx.update(queue).set(fields).where(current).returning({ id: queue.id });
    if (rows[0]) await finishAction(tx, orgId, attempt,
      outcome === "unknown" ? "unknown" : uploaded && !input.confirmStart || outcome === "started" ? "acknowledged" : "rejected");
  });
  if (outcome === "unknown") return { error: uncertainUpload
    ? "Upload unconfirmed. Check the printer before another command."
    : "Start unconfirmed. Check the printer before another command.", code: 502 } as const;
  if (uploaded && !input.confirmStart) return { uploaded: true } as const;
  if (outcome !== "started") return { error: message, code: 409 } as const;
  return { started: true } as const;
}
