import type { DimensionsMm } from "./schemas.js";
import type { WorkshopProfile } from "./workshop.js";
import type { MaterialReadiness } from "./plate-plan.js";

export type FitVerdict = "fits" | "change" | "unknown" | "excluded";
export type FitReason = { field: string; verdict: FitVerdict; detail: string };
export type PrinterFit = { printerId: string; verdict: FitVerdict; reasons: FitReason[] };
export type FitPrinter = { id: string; profile: WorkshopProfile };
export type FitRequest = {
  size: DimensionsMm | null; format: string; nozzle?: string; hotend?: string;
  firmware?: string; printerProfile?: string; material?: string;
  slots?: { slot: number; material: string | null; remainingGrams?: number | null }[];
  readiness?: MaterialReadiness[];
  grams?: number | null; reservedPrinterId?: string | null;
  last?: { printerId: string; setup: WorkshopProfile } | null;
};

export function printerFit(printer: FitPrinter, request: FitRequest): PrinterFit {
  const { profile } = printer;
  const reasons: FitReason[] = [];
  const add = (field: string, verdict: FitVerdict, detail: string) => reasons.push({ field, verdict, detail });
  if (["off", "repair", "stored"].includes(profile.mode ?? "")) add("mode", "excluded", `Printer marked ${profile.mode}.`);
  else if (profile.mode === "experimental" && request.reservedPrinterId !== printer.id) add("mode", "change", "Printer reserved for experiments. Choose it explicitly.");
  if (request.size && profile.bed) {
    const { x, y, z } = request.size;
    const { x: bx, y: by, z: bz } = profile.bed;
    if ([x, y, z, bx, by, bz].every(v => Number.isFinite(v) && v > 0)) {
      const flat = x <= bx && y <= by;
      add("bed", flat && z <= bz ? "fits" : "change",
        `${x} × ${y} × ${z} mm against ${bx} × ${by} × ${bz} mm. Verify clearance and orientation.`);
    } else add("bed", "unknown", "Part or bed dimensions are invalid.");
  } else add("bed", "unknown", "Part or bed dimensions are unknown.");
  const exact = (field: string, expected: string | undefined, actual: string | undefined, required = false) => {
    if (!expected?.trim()) {
      if (required) add(field, "unknown", `Expected ${field} is unknown.`);
      return;
    }
    if (!actual?.trim()) return add(field, "unknown", `Installed ${field} is unknown. Expected ${expected}.`);
    add(field, expected.trim().toLowerCase() === actual.trim().toLowerCase() ? "fits" : "change",
      `Expected ${expected}. Printer lists ${actual}.`);
  };
  exact("nozzle", request.nozzle, profile.nozzle, true);
  exact("hotend", request.hotend, profile.hotend);
  exact("firmware", request.firmware, profile.firmware);
  exact("printer profile", request.printerProfile, profile.printerProfile, true);
  exact("material", request.material, profile.material, true);
  if (request.format) {
    if (!profile.formats?.length) add("format", "unknown", `Support for ${request.format} is unconfirmed.`);
    else add("format", profile.formats.includes(request.format as NonNullable<WorkshopProfile["formats"]>[number]) ? "fits" : "change",
      `${request.format} ${profile.formats.includes(request.format as NonNullable<WorkshopProfile["formats"]>[number]) ? "is listed" : "is not listed"} for this printer.`);
  } else add("format", "unknown", "Sliced print format is unknown.");
  for (const slot of request.slots ?? []) {
    if (!slot.material) add(`slot ${slot.slot + 1}`, "unknown", "Material is unknown.");
    else exact(`slot ${slot.slot + 1} material`, slot.material, profile.material);
    const check = request.readiness?.find(row => row.slot === slot.slot);
    if (check) {
      const verdict = check.status === "ready" ? "fits" : ["stale", "unknown"].includes(check.status) ? "unknown" : "change";
      add(`slot ${slot.slot + 1} stock`, verdict, check.detail);
      if (check.status === "ready") add(`slot ${slot.slot + 1} loaded`, "unknown", "Check the recorded spool at the printer before starting.");
      continue;
    }
    if (request.grams != null && slot.remainingGrams != null && slot.remainingGrams < request.grams)
      add(`slot ${slot.slot + 1} stock`, "change", `${slot.remainingGrams} g recorded, ${request.grams} g estimated. This does not confirm a loaded spool.`);
    add(`slot ${slot.slot + 1} loaded`, "unknown", "Recorded stock does not confirm this spool is loaded.");
  }
  if (request.last) {
    if (request.last.printerId === printer.id) add("last success", "fits", "This exact printer has a confirmed successful print.");
    else add("last success", "unknown", "The last confirmed success used another printer.");
    for (const field of ["nozzle", "hotend", "firmware", "material", "printerProfile"] as const) {
      const before = request.last.setup[field], now = profile[field];
      if (!before && !now) continue;
      const same = request.last.printerId === printer.id;
      if (!before || !now) add(same ? `changed ${field}` : `comparison ${field}`, "unknown",
        `Last success recorded ${before || "unknown"}. ${same ? "This printer" : "Candidate printer"} lists ${now || "unknown"}.`);
      else if (before.toLowerCase() !== now.toLowerCase()) add(same ? `changed ${field}` : `comparison ${field}`, "change",
        `Last success used ${before}. ${same ? "This printer" : "Candidate printer"} lists ${now}.`);
    }
  }
  const verdict: FitVerdict = reasons.some(r => r.verdict === "excluded") ? "excluded" :
    reasons.some(r => r.verdict === "change") ? "change" :
      reasons.some(r => r.verdict === "unknown") ? "unknown" : "fits";
  return { printerId: printer.id, verdict, reasons };
}
