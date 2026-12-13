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
