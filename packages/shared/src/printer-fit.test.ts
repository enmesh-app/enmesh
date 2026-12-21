import { describe, expect, it } from "vitest";
import { printerFit } from "./printer-fit.js";

const printer = { id: "printer-a", profile: {
  bed: { x: 200, y: 200, z: 200 }, nozzle: "0.4 mm", hotend: "Revo", firmware: "Klipper",
  material: "PETG", printerProfile: "Voron PETG", formats: ["gcode"] as ("gcode")[], mode: "normal" as const,
} };
const request = { size: { x: 150, y: 100, z: 10 }, format: "gcode", nozzle: "0.4 mm",
  material: "PETG", printerProfile: "Voron PETG" };

describe("printer evidence", () => {
  it("keeps physical loading unverified when saved stock is sufficient", () => {
    const match = printerFit(printer, { ...request, slots: [{ slot: 0, material: "PETG" }],
      readiness: [{ slot: 0, grams: 40, available: 100, status: "ready", detail: "Enough recorded stock." }] });
    expect(match.verdict).toBe("unknown");
    expect(match.reasons).toContainEqual(expect.objectContaining({ field: "slot 1 loaded", verdict: "unknown" }));
  });
  it("requires explicit dimensions and avoids a fit claim for unknown hardware", () => {
    expect(printerFit(printer, request).verdict).toBe("fits");
    const unknown = printerFit({ ...printer, profile: {} }, request);
    expect(unknown.verdict).toBe("unknown");
    expect(unknown.reasons.map(reason => reason.field)).toContain("bed");
  });
  it("marks a part that exceeds the recorded bed and a wrong profile for review", () => {
    const result = printerFit(printer, { ...request, size: { x: 201, y: 100, z: 10 }, printerProfile: "Other" });
    expect(result.verdict).toBe("change");
    expect(result.reasons.filter(reason => reason.verdict === "change").map(reason => reason.field))
      .toEqual(["bed", "printer profile"]);
  });
  it("excludes stored and repair machines and respects experimental reservations", () => {
    expect(printerFit({ ...printer, profile: { ...printer.profile, mode: "stored" } }, request).verdict).toBe("excluded");
    expect(printerFit({ ...printer, profile: { ...printer.profile, mode: "repair" } }, request).verdict).toBe("excluded");
    expect(printerFit({ ...printer, profile: { ...printer.profile, mode: "experimental" } }, request).verdict).toBe("change");
    expect(printerFit({ ...printer, profile: { ...printer.profile, mode: "experimental" } },
      { ...request, reservedPrinterId: printer.id }).verdict).toBe("fits");
  });
  it("uses the exact successful printer and flags hardware changes", () => {
    const changed = printerFit(printer, { ...request, last: { printerId: printer.id,
      setup: { nozzle: "0.6 mm", material: "PLA", firmware: "Klipper" } } });
    expect(changed.reasons.map(reason => reason.field)).toContain("changed nozzle");
    expect(changed.reasons.map(reason => reason.field)).toContain("changed material");
    expect(printerFit(printer, { ...request, last: { printerId: "other", setup: printer.profile } })
      .reasons.find(reason => reason.field === "last success")?.verdict).toBe("unknown");
    const other = printerFit(printer, { ...request, last: { printerId: "other", setup: { nozzle: "0.6 mm" } } });
    expect(other.reasons.map(reason => reason.field)).toContain("comparison nozzle");
  });
  it("never treats stock as confirmation that a spool is loaded", () => {
    const result = printerFit(printer, { ...request, slots: [{ slot: 0, material: "PETG", remainingGrams: 40 }], grams: 120 });
    expect(result.verdict).toBe("change");
    expect(result.reasons).toContainEqual(expect.objectContaining({ field: "slot 1 loaded", verdict: "unknown" }));
    expect(result.reasons).toContainEqual(expect.objectContaining({ field: "slot 1 stock", verdict: "change" }));
  });
});
