import type { PrinterStatus, WorkshopFilter, WorkshopPrinter } from "@enmesh/shared";
import type { QueueItemDto } from "../../lib/api.js";

const states: Record<PrinterStatus["state"], string> = {
  ready: "Ready", idle: "Idle", complete: "Reported complete", error: "Printer error", cancelled: "Cancelled",
  paused: "Paused", starting: "Starting", busy: "Busy", printing: "Printing", attention: "Needs attention",
  blocked: "Address blocked", unauthorized: "Access denied", unavailable: "No reading", offline: "Offline",
  key_unreadable: "Key unreadable",
};
export const modes = { normal: "Normal", experimental: "Experimental", repair: "Under repair", off: "Off", stored: "Stored" };
const faults = new Set(["error", "attention", "paused", "cancelled"]);
const disconnected = new Set(["offline", "blocked", "unauthorized", "unavailable", "key_unreadable"]);

export function describePrinter(printer: WorkshopPrinter, item?: QueueItemDto, now = Date.now()) {
  const { profile, status, lastGood, lastGoodAt, polledAt, openJobs = 0 } = printer;
  const mode = profile.mode ?? "normal";
  const intentional = mode === "off" || mode === "stored" || mode === "repair";
  const old = !!polledAt && now - Date.parse(polledAt) > 90_000;
  const lost = old || !status || disconnected.has(status.state);
  const active = !lost && (status.state === "printing" || status.state === "paused");
  const reading = lost ? lastGood : status;
  const stale = !!reading && lost;
  const name = profile.nickname || printer.name;
  const state = old ? "Stale" : status ? states[status.state] : "Waiting for reading";
  const label = intentional && lost ? modes[mode] : state;
  const needsResult = !!item && !active;
  const pendingStart = item?.dispatchState === "unknown" || item?.dispatchState === "sending";
  const attention = openJobs > 0 || needsResult || pendingStart ||
    (lost ? !intentional && (!!status || old) : faults.has(status.state) || Boolean(status.runout));
  const next = pendingStart ? "Check the start request in Print Queue" :
    openJobs ? `Review ${openJobs} ${openJobs === 1 ? "job" : "jobs"}` :
    needsResult ? "Check the part before recording a result" :
    stale && !intentional ? "Check the connection" :
    !lost && status.runout ? "Check the filament and runout sensor" :
    status?.state === "paused" ? "Check why the job paused" :
    attention ? "Inspect the printer" : null;
  const setup = printer.lastSuccess?.setup;
  const changed = (["nozzle", "firmware", "material", "enclosure"] as const)
    .filter(key => setup?.[key] && setup[key] !== profile[key]);
  const searchable = [
    printer.name, printer.kind, label, ...Object.values(profile).flat(), reading?.filename,
    item?.build?.name, item?.build?.plate, item?.filename, item?.notes,
    printer.lastSuccess?.filename, printer.lastSuccess?.build?.name, ...Object.values(setup ?? {}).flat(),
  ].filter(Boolean).join(" ").toLowerCase();
  return { printer, item, name, mode, state, label, active, reading, lastGoodAt, stale, attention, next, changed, searchable };
}

export type WorkshopRow = ReturnType<typeof describePrinter>;

export function workshopRows(printers: WorkshopPrinter[], queue: QueueItemDto[], pins: string[], now = Date.now()) {
  const claims = new Map(queue.filter(q => q.dispatchPrinterId && q.dispatchState).map(q => [q.dispatchPrinterId, q]));
  const pinned = new Set(pins);
  const rank = (r: WorkshopRow) => Number(r.attention) * 4 + Number(r.active) * 2 + Number(pinned.has(r.printer.id));
  return printers.map(p => describePrinter(p, claims.get(p.id), now))
    .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function matchesView(row: WorkshopRow, filter: WorkshopFilter, pins: string[]) {
  const { search, mode } = filter;
  const included = mode === "all" || (mode === "pinned" && pins.includes(row.printer.id))
    || (mode === "attention" && row.attention) || (mode === "active" && row.active) || mode === row.mode;
  return included && search.trim().toLowerCase().split(/\s+/).every(word => row.searchable.includes(word));
}
