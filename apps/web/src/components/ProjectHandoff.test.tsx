import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PreparedProject } from "@enmesh/shared";
import { api } from "../lib/api.js";
import { ProjectHandoff } from "./ProjectHandoff.js";

const fixture: PreparedProject = {
  target: "prusaslicer", filename: "case-prusaslicer.3mf", sizeBytes: 321, cached: false,
  expiresAt: new Date(Date.now() + 300_000).toISOString(), downloadPath: "/copy",
  slicerUri: "prusaslicer://open?file=link",
  report: { source: "unknown", original: false, objects: 4, instances: 7, plates: 2,
    paintedFaces: 12, filamentSlots: 3, warnings: ["Review plate boundaries."] },
};
function open() {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}>
    <ProjectHandoff id="file" filename="case.3mf" target="prusaslicer" close={() => {}} />
  </QueryClientProvider>);
}

it("shows the review before handoff, with separate download and desktop links", async () => {
  const prepare = vi.spyOn(api, "prepareProject").mockResolvedValue(fixture);
  open();
  expect(await screen.findByText("Unknown source")).toBeVisible();
  expect(prepare).toHaveBeenCalledWith("file", "prusaslicer");
  expect(screen.getByText(/12 painted triangles/)).toBeVisible();
  expect(screen.getByText("Review plate boundaries.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Open in PrusaSlicer" })).toHaveAttribute("href", fixture.slicerUri);
  expect(screen.getByRole("link", { name: "Download copy" })).toHaveAttribute("href", "/copy");
  prepare.mockRestore();
});

it("keeps original access on failure and retries without claiming a conversion for native files", async () => {
  const prepare = vi.spyOn(api, "prepareProject").mockRejectedValueOnce(new Error("Busy"))
    .mockResolvedValueOnce({ ...fixture, report: { ...fixture.report, original: true, source: "prusaslicer", objects: null, instances: null, plates: null, paintedFaces: null, filamentSlots: null, warnings: ["Review modifiers."] } });
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Busy");
  expect(screen.queryByRole("link", { name: /Open in/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Download original" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/matches this slicer/)).toBeVisible();
  expect(screen.getByText("Review modifiers.")).toBeVisible();
  expect(screen.queryByText("Objects")).toBeNull();
  expect(screen.queryByText(/excludes support paint/)).toBeNull();
  prepare.mockRestore();
});

it("prepares only the selected plate when opened from plate planning", async () => {
  const prepare = vi.spyOn(api, "prepareProject").mockResolvedValue(fixture);
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>
    <ProjectHandoff id="file" filename="case.3mf" target="prusaslicer" initialPlate={2} close={() => {}} />
  </QueryClientProvider>);
  expect(await screen.findByText("Unknown source")).toBeVisible();
  expect(prepare).toHaveBeenCalledWith("file", "prusaslicer", 2);
  prepare.mockRestore();
});

import { ProjectBatch } from "./ProjectBatch.js";
import { differences } from "./ProjectComparison.js";
import { presets } from "./ProjectPresets.js";
import type { LayoutItem } from "@enmesh/shared";

it("compares the reported positions, plate, paint and assignments", () => {
  const item: LayoutItem = { object: 1, name: "base", printable: true, slots: [1], plate: 1,
    bounds: [0, 1, 3, 4], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], paint: "a", assignment: "b" };
  expect(differences(item, item)).toEqual([]);
  expect(differences(item, { ...item, plate: null, bounds: [0, 2, 3, 4], paint: "b", assignment: "c" }))
    .toEqual(["Plate 1 to unknown", "Placement changed", "Paint changed", "Material, color or slot changed"]);
});

it("reads local profile names and material identity without commands", () => {
  expect(presets('[printer:Home]\nstart_gcode = DROP\n[filament:Basic]\n[print:Fast]'))
    .toEqual([{ kind: "printer", name: "Home" }, { kind: "material", name: "Basic" }]);
  expect(presets('{"name":"Black","type":"filament","filament_type":["PLA"],"start_gcode":"DROP"}'))
    .toEqual([{ kind: "material", name: "Black", material: "PLA" }]);
  expect(() => presets('{"type":"process","name":"Quality"}')).toThrow();
});

it("continues after an error and retries just the failed project", async () => {
  const prepare = vi.spyOn(api, "prepareProject").mockRejectedValueOnce(new Error("Busy")).mockResolvedValue(fixture);
  render(<ProjectBatch files={[{ id: "a", filename: "base" }, { id: "b", filename: "lid" }]} close={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: "PrusaSlicer" }));
  await user.click(screen.getByText("Prepare 2 files"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Busy");
  expect(await screen.findByText("Review file")).toBeVisible();
  await user.click(screen.getByText("Retry"));
  expect(await screen.findAllByText("Review file")).toHaveLength(2);
  expect(prepare.mock.calls.map(([id]) => id)).toEqual(["a", "b", "a"]);
  prepare.mockRestore();
});
