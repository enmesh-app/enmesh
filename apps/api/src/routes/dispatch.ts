import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { isInventoryKind, DISPATCH_RECOVERY_MS, MAX_DISPATCH_BYTES, type DispatchPrint, type ResolveDispatch } from "@enmesh/shared";
import { fileEntries, printQueueItems as queue, storageSources, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { dispatchAllowed } from "../integrations/lan.js";
import type { StartResult } from "../integrations/dispatch.js";
import { printerAdapters } from "../integrations/printers.js";
import { collectStreamToBuffer, createStorageDriver, LocalStorageDriver } from "../storage/index.js";
import { availableBytes } from "./file-visibility.js";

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

function resultFields(result: StartResult) {
  const dispatchVersion = randomUUID();
  if (result === "not_started") return { ...clearDispatch, dispatchVersion };
  return { dispatchVersion, dispatchState: result, status: result === "started" ? "printing" : "queued" };
}

// A lost acknowledgement is not a failure to start. Only an operator can
// release the claim. Allow recovery after a process crash, past the send deadline.
export async function resolveDispatch(orgId: string, id: string, input: ResolveDispatch) {
  const [updated] = await withOrgTx(orgId, tx => tx.update(queue).set(resultFields(input.outcome))
    .where(and(eq(queue.orgId, orgId), eq(queue.id, id), eq(queue.dispatchVersion, input.version),
      or(eq(queue.dispatchState, "unknown"), and(eq(queue.dispatchState, "sending"),
        lt(queue.dispatchAt, new Date(Date.now() - DISPATCH_RECOVERY_MS))))))
    .returning({ id: queue.id }));
  return updated;
}

async function claim(printer: Printer, input: DispatchPrint, attempt: string) {
  const { orgId } = printer;
  return withOrgTx(orgId, async tx => {
    // Lock in printer order first. The unique index also guards across API instances.
    const [connection] = await tx.select().from(printers)
      .where(and(eq(printers.orgId, orgId), eq(printers.id, printer.id))).for("update");
    if (!connection || connection.origin !== printer.origin || connection.kind !== printer.kind) return;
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

export async function dispatchPrint(printer: Printer, apiKey: string | undefined, input: DispatchPrint) {
  const { orgId, origin, kind } = printer;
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
  const target = await claim(printer, input, attempt);
  if (!target) return { error: "The printer or queue item is unavailable. Refresh the queue.", code: 409 } as const;

  const current = and(eq(queue.orgId, orgId), eq(queue.id, input.queueItemId),
    eq(queue.dispatchVersion, attempt), eq(queue.dispatchState, "sending"));
  const dispatch = adapter.dispatch;
  let message = "Hub could not verify the file. Refresh the catalog before printing.";
  let startRequested = false;
  async function send(file: File, source: typeof storageSources.$inferSelect): Promise<StartResult> {
    const bytes = await readVerified(file, source, signal);
    if (!bytes) return "not_started";
    message = "The printer is not ready. Hub sent no start request.";
    if (!await ready()) return "not_started";
    message = "Hub could not confirm the upload. Hub sent no start request.";
    const remote = await dispatch.upload(connection, bytes, input.sha256, signal);
    if (!remote) return "not_started";

    message = "The printer or file changed. Hub sent no start request.";
    if (!await ready()) return "not_started";
    const [valid] = await withOrgTx(orgId, tx => tx.select({ id: queue.id }).from(queue)
      .innerJoin(fileEntries, and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, queue.fileEntryId)))
      .where(and(current, eq(fileEntries.sha256, input.sha256), availableBytes())));
    if (!valid || signal.aborted || !dispatchAllowed(orgId, origin)) return "not_started";

    // From this point, transport failure can mean that the printer started.
    startRequested = true;
    message = "The printer rejected the start request.";
    return dispatch.start(connection, remote, signal);
  }

  const outcome = await send(target.file, target.source).catch(() => startRequested ? "unknown" as const : "not_started" as const);
  await withOrgTx(orgId, tx => tx.update(queue).set(resultFields(outcome)).where(current));
  if (outcome === "unknown") return { error: "Start unconfirmed. Inspect the printer before resolving this request.", code: 502 } as const;
  if (outcome !== "started") return { error: message, code: 409 } as const;
  return { started: true } as const;
}
