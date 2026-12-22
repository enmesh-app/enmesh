import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlatePlan, PlateSuccess, WorkshopPrinter } from "@enmesh/shared";
import type { FileEntryDto, FilamentDto } from "../../lib/api.js";
import { PlateMatch } from "./PlateMatch.js";

const source = { id: "file", category: "gcode", format: "gcode", dimensionsMm: { x: 120, y: 100, z: 40 },
  extractedMetaJson: { gcode: { plates: [{ profile: "Candidate profile", material: "PETG" }] } } } as unknown as FileEntryDto;
const plan = { printerId: "printer", nozzle: "0.4 mm", printerProfile: "Candidate profile", material: "PETG",
  sourceId: "file", plateIndex: 0, layout: null, slots: [], grams: 100 } as unknown as PlatePlan;
const printer = { id: "printer", name: "Core XY", kind: "moonraker", profile: {
  nickname: "Atlas", mode: "normal", bed: { x: 200, y: 200, z: 200 }, nozzle: "0.6 mm",
  material: "PETG", printerProfile: "Candidate profile", formats: ["gcode"],
} } as WorkshopPrinter;
const last = { printerId: "prior", setup: { nozzle: "0.4 mm" }, endedAt: "2026-12-20T12:00:00Z", plan: null } as PlateSuccess;

describe("plate printer review", () => {
  it("shows mismatched hardware and the actual last successful printer", () => {
    const onChange = vi.fn();
    render(<PlateMatch file={source} slice={null} plan={plan} printers={[printer]}
      filaments={[] as FilamentDto[]} last={last} onChange={onChange} />);
    expect(screen.getByRole("status").textContent).toContain("Atlas (Core XY) · change");
    expect(screen.getByText(/Expected 0.4 mm. Printer lists 0.6 mm/)).toBeTruthy();
    expect(screen.getByText(/Candidate printer lists 0.6 mm/)).toBeTruthy();
    expect(screen.getByText(/Last confirmed success/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Material"), { target: { value: "PLA" } });
    expect(onChange).toHaveBeenCalledWith({ material: "PLA" });
  });
  it("asks for a slice before claiming file-format compatibility", () => {
    const unsliced = { ...source, category: "mesh", format: "stl" } as FileEntryDto;
    render(<PlateMatch file={unsliced} slice={null} plan={plan} printers={[printer]}
      filaments={[]} last={null} onChange={vi.fn()} />);
    expect(screen.getByText(/Choose a slicer and review the returned print file/)).toBeTruthy();
    expect(screen.getByText(/Sliced print format is unknown/)).toBeTruthy();
  });
  it("previews another printer without changing the choice, and adds or removes a slot", () => {
    const onChange = vi.fn();
    const alternative = { ...printer, id: "spare", name: "Spare", profile: { ...printer.profile, nickname: "", nozzle: "0.4 mm" } };
    const spool = { id: "spool", brand: "Brand", material: "PETG", colorName: "Blue", remainingGrams: 900 } as FilamentDto;
    render(<PlateMatch file={source} slice={null} plan={plan} printers={[printer, alternative]}
      filaments={[spool]} last={last} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /^Spare/ }));
    expect(screen.getByRole("status").textContent).toContain("Spare");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add slot 1" }));
    expect(onChange).toHaveBeenCalledWith({ slots: [{ slot: 0, filamentId: "spool" }] });
  });
});
