import { expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import type { PlatePlan } from "@enmesh/shared";
import { api, type FileEntryDto } from "../../lib/api.js";
import { PlateSlice } from "./PlateSlice.js";

vi.mock("../LayerPreview.js", () => ({ LayerPreview: ({ file, plateIndex }: { file: FileEntryDto; plateIndex: number | null }) =>
  <p>Preview {file.filename} plate {plateIndex ?? "unmatched"}</p> }));
vi.mock("../ProjectHandoff.js", () => ({ ProjectHandoff: () => <p>Project handoff</p> }));

const hash = "a".repeat(64);
const source = { id: "source", filename: "build.3mf", format: "3mf", sha256: hash,
  extractedMetaJson: {} } as FileEntryDto;
const gcode = { id: "slice", filename: "build.gcode", format: "gcode", sha256: "b".repeat(64),
  extractedMetaJson: { gcode: { sha256: "b".repeat(64), layerCount: 1,
    plates: [{ filamentGrams: 42, printTimeSeconds: 3600, slicerName: "PrusaSlicer" }] } } } as FileEntryDto;
const plan: PlatePlan = { sourceId: source.id, sourceSha256: hash, plateIndex: 0, sliceId: null,
  sliceSha256: null, slicePlate: null, layout: null, printerId: null, nozzle: "", material: "", process: "",
  printerProfile: "", slicer: "prusaslicer", costPerKg: 25, slots: [], minutes: null, grams: null,
  hold: false, startAfter: null, startBefore: null, prerequisite: null };
const props = { orgId: "org", studio: null, file: source, slice: null, files: [gcode], modelSetId: null,
  plan, last: null, onChange: vi.fn(), onSlice: vi.fn() };

const mount = (element: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (child: React.ReactElement) => <QueryClientProvider client={client}>{child}</QueryClientProvider>;
  const mounted = render(wrap(element));
  return { ...mounted, remount: (child: React.ReactElement) => mounted.rerender(wrap(child)) };
};

it("reviews an already sliced queue file and its reported estimates", () => {
  mount(<PlateSlice {...props} file={gcode} files={[]} slice={gcode} plan={{ ...plan, sourceId: gcode.id, sliceId: gcode.id }} />);
  expect(screen.getByText("Preview build.gcode plate 0")).toBeVisible();
  expect(screen.getByText(/60 min · 42.0 g · \$1.05/)).toBeVisible();
  expect(screen.getByText(/File reports PrusaSlicer/)).toBeVisible();
});

it("keeps original access alongside slicer handoff", async () => {
  const user = userEvent.setup();
  mount(<PlateSlice {...props} />);
  await user.click(screen.getByRole("button", { name: "Open source in slicer" }));
  expect(screen.getByText("Project handoff")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download original" })).toHaveAttribute("href", api.fileDownloadUrl(source.id));
});

it("maps source plate IDs to G-code ordinals without guessing a returned multi-plate slice", () => {
  const twoPlate = { ...gcode, extractedMetaJson: { plates: [{ index: 1 }, { index: 4 }],
    gcode: { sha256: gcode.sha256!, layerCount: 2, plates: [
      { filamentGrams: 10, printTimeSeconds: 600 }, { filamentGrams: 20, printTimeSeconds: 1200 },
    ] } } } as FileEntryDto;
  const result = mount(<PlateSlice {...props} file={twoPlate} files={[]} slice={twoPlate}
    plan={{ ...plan, sourceId: twoPlate.id, plateIndex: 4, sliceId: twoPlate.id }} />);
  expect(screen.getByText("Preview build.gcode plate 1")).toBeVisible();
  expect(screen.getByText(/20 min · 20.0 g · \$0.50/)).toBeVisible();
  result.remount(<PlateSlice {...props} file={source} files={[twoPlate]} slice={twoPlate}
    plan={{ ...plan, sliceId: twoPlate.id }} />);
  expect(screen.getByText("Preview build.gcode plate unmatched")).toBeVisible();
  expect(screen.getByText(/Time unknown · Material unknown · Cost unknown/)).toBeVisible();
});

it("links an uploaded G-code revision to the intact source", async () => {
  const upload = vi.spyOn(api, "uploadFile").mockResolvedValue({ fileEntry: gcode, job: {} as never });
  const link = vi.spyOn(api, "linkGcode").mockResolvedValue({} as never);
  const onSlice = vi.fn();
  const user = userEvent.setup();
  mount(<PlateSlice {...props} files={[]} modelSetId="set" onSlice={onSlice} />);
  await user.upload(screen.getByLabelText("Import returned G-code"), new File(["G1 X1"], "build.gcode"));
  await user.click(screen.getByRole("button", { name: "Upload and review" }));
  expect(await screen.findByText(/Slice linked to this source/)).toBeVisible();
  expect(onSlice).toHaveBeenCalledWith(gcode);
  expect(link).toHaveBeenCalledWith("set", { fileEntryId: gcode.id, sha256: gcode.sha256,
    sourceFileEntryId: source.id, sourceSha256: source.sha256 });
  upload.mockRestore(); link.mockRestore();
});

it("keeps a pending upload in the dialog and selects it after indexing", async () => {
  const pending = { ...gcode, sha256: null, extractedMetaJson: {} } as FileEntryDto;
  const upload = vi.spyOn(api, "uploadFile").mockResolvedValue({
    fileEntry: pending, job: { id: "index-job", status: "running" } as never,
  });
  let finish!: () => void;
  const indexed = new Promise<void>(resolve => { finish = resolve; });
  const getFile = vi.spyOn(api, "getFile").mockImplementation(async () => {
    await indexed;
    return { entry: gcode, children: [], licenseDocuments: [] };
  });
  const listJobs = vi.spyOn(api, "listJobs").mockResolvedValue({ items: [] });
  const link = vi.spyOn(api, "linkGcode").mockResolvedValue({} as never);
  const onSlice = vi.fn();
  const user = userEvent.setup();
  const renderSlice = (active: boolean) => <PlateSlice {...props} files={[]} active={active} modelSetId="set" onSlice={onSlice} />;
  const view = mount(renderSlice(true));
  await user.upload(screen.getByLabelText("Import returned G-code"), new File(["G1 X1"], "build.gcode"));
  await user.click(screen.getByRole("button", { name: "Upload and review" }));
  await waitFor(() => expect(getFile).toHaveBeenCalledWith("slice"));
  view.remount(renderSlice(false));
  expect(screen.queryByLabelText("Import returned G-code")).toBeNull();
  finish();
  await waitFor(() => expect(onSlice).toHaveBeenCalledWith(gcode));
  view.remount(renderSlice(true));
  expect(onSlice).toHaveBeenCalledWith(pending);
  expect(link).toHaveBeenCalledTimes(1);
  expect(getFile).toHaveBeenCalledWith("slice");
  upload.mockRestore(); getFile.mockRestore(); listJobs.mockRestore(); link.mockRestore();
});
