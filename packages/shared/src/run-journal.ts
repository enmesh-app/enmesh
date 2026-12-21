import { z } from "zod";
import type { PlatePlan } from "./plate-plan.js";
import type { WorkshopProfile } from "./workshop.js";

export type JournalPrinter = {
  id: string; name: string; disconnected: boolean;
};

export type RunBase = {
  key: string; // attempt:<uuid>, job:<uuid> or run:<uuid>
  printerId: string | null; printerName: string | null;
  date: string; // ISO, UTC
  endedAt?: string | null;
  filename: string | null; revision: string | null; material: string | null;
  outcome: "done" | "partial" | "failed" | "cancelled" | "unknown";
  usable: number | null;
  setup: WorkshopProfile | null;
  plan: PlatePlan | null;
  originalNotes: string | null;
  seconds: number | null; estimatedSeconds: number | null;
  grams: number | null; estimatedGrams: number | null; wasteGrams: number | null;
  cost: number | null; currency: string | null;
};

export const JournalNoteSchema = z.strictObject({
  tags: z.array(z.string().trim().min(1).max(48)).max(20),
  notes: z.string().trim().max(2000),
  failure: z.string().trim().max(500),
  fix: z.string().trim().max(1000),
  energyKwh: z.number().min(0).max(1_000_000).nullable(),
  energySource: z.enum(["measured", "estimated"]),
});
export type JournalNote = z.infer<typeof JournalNoteSchema>;
export type JournalRun = RunBase & {
  note: JournalNote;
  version: string | null;
  photos: string[];
};
export type Journal = { items: JournalRun[]; printers: JournalPrinter[] };

export type RunFilter = { search: string; printerId: string; from: string; to: string; outcome: string };

export function filterRuns(items: JournalRun[], filter: RunFilter) {
  const words = filter.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(row => {
    const day = row.date.slice(0, 10);
    if ((filter.from && day < filter.from) || (filter.to && day > filter.to) ||
      (filter.outcome && filter.outcome !== "all" && row.outcome !== filter.outcome) ||
      (filter.printerId && filter.printerId !== "all" && row.printerId !== filter.printerId)) return false;
    if (!words.length) return true;
    const text = [row.printerName, day, row.outcome, row.filename, row.revision, row.material,
      row.originalNotes, row.note.notes, row.note.failure, row.note.fix, ...row.note.tags,
      JSON.stringify(row.setup ?? {}), JSON.stringify(row.plan ?? {})].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}

// Use the stable machine ID. A reused name does not make two printers the same machine.
export function lastGood(items: JournalRun[], current: JournalRun) {
  if (!current.printerId) return;
  return items.filter(r => r.printerId === current.printerId && r.date < current.date && r.outcome === "done")
    .sort((a, b) => b.date.localeCompare(a.date))[0];
}

function cell(value: string | number | null) {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function journalCsv(items: JournalRun[]) {
  const header = "Run,Date UTC,Printer ID,Printer,File,Revision,Material,Outcome,Usable parts,Seconds,Estimated seconds," +
    "Grams,Estimated grams,Waste grams,Material cost,Currency,Energy kWh,Energy source,Original notes,Tags,Notes," +
    "Failure,Fix,Photos,Machine settings,Plate plan";
  const rows = items.map(r => [r.key, r.date, r.printerId, r.printerName, r.filename, r.revision, r.material, r.outcome,
    r.usable, r.seconds, r.estimatedSeconds, r.grams, r.estimatedGrams, r.wasteGrams, r.cost, r.currency, r.note.energyKwh,
    r.note.energyKwh === null ? null : r.note.energySource, r.originalNotes, r.note.tags.join(", "), r.note.notes,
    r.note.failure, r.note.fix, r.photos.length, r.setup && JSON.stringify(r.setup), r.plan && JSON.stringify(r.plan)]
    .map(cell).join(","));
  return [header, ...rows].join("\r\n") + "\r\n";
}

// Estimates fill gaps only. Never add a plan to its actual reading.
export function journalTotals(items: JournalRun[]) {
  const runs = items.filter(r => r.outcome === "done" || r.outcome === "partial" || r.outcome === "failed");
  const count = runs.length;
  const successes = runs.filter(r => r.outcome === "done").length;
  function sum(read: (r: JournalRun) => number | null) {
    const known = runs.map(read).filter(v => v !== null);
    return { count: known.length, value: known.length ? known.reduce((a, b) => a + b, 0) : null };
  }
  const parts = sum(r => r.usable);
  const currencies = new Set(runs.map(r => r.currency).filter(Boolean));
  const currency = currencies.size === 1 ? runs.find(r => r.currency)?.currency : null;
  const cost = sum(r => r.cost);
  const days = items.map(r => r.date.slice(0, 10)).sort();
  return {
    count, successes, rate: count ? successes * 100 / count : null,
    first: days[0], last: days.at(-1),
    parts, currency, mixed: currencies.size > 1,
    perPart: currency && parts.count === count && parts.value && cost.count === count && cost.value !== null
      ? cost.value / parts.value : null,
    seconds: sum(r => r.seconds), plannedSeconds: sum(r => r.seconds === null ? r.estimatedSeconds : null),
    grams: sum(r => r.grams), plannedGrams: sum(r => r.grams === null ? r.estimatedGrams : null),
    waste: sum(r => r.wasteGrams),
    energy: sum(r => r.note.energySource === "measured" ? r.note.energyKwh : null),
    plannedEnergy: sum(r => r.note.energySource === "estimated" ? r.note.energyKwh : null),
  };
}
