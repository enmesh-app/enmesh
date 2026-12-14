import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UserPreferencesSchema } from "@enmesh/shared";
import type { FileEntryDto } from "../lib/api.js";

const updateFileMock = vi.fn();

vi.mock("./ThreeViewer.js", () => ({
  ThreeViewer: ({
    url,
    format,
    assemblyParts,
  }: {
    url: string;
    format: string;
    assemblyParts?: Array<{ id: string; name: string }>;
  }) => (
    <div
      data-testid="three-viewer-stub"
      data-url={url}
      data-format={format}
      data-part-count={String(assemblyParts?.length ?? 0)}
    />
  ),
}));

vi.mock("../lib/api.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/api.js")>("../lib/api.js");
  return {
    ...actual,
    api: {
      getFile: vi.fn(),
      gcodePreview: vi.fn(),
      listModelSets: vi.fn(),
      reviewLicense: vi.fn(),
      listScreenshots: vi.fn().mockResolvedValue({ items: [] }),
      updateFile: (...args: unknown[]) => updateFileMock(...args),
      listIntegrations: vi.fn().mockResolvedValue({ items: [] }),
      fileDownloadUrl: (id: string) => `/api/v1/files/${id}/download`,
      fileDerivativeUrl: (id: string) => `/api/v1/files/${id}/derivative`,
      fileThumbnailUrl: (id: string) => `/api/v1/files/${id}/thumbnail`,
    },
  };
});

import { api } from "../lib/api.js";
import { FileDetailDrawer } from "./FileDetailDrawer.js";

const SAMPLE_FILE: FileEntryDto = {
  id: "file-drawer-1",
  orgId: "org-1",
  storageSourceId: "src-1",
  parentArchiveId: null,
  relativePath: "parts/bracket.stl",
  innerPath: null,
  filename: "bracket.stl",
  format: "stl",
  category: "mesh",
  sizeBytes: 2048,
  sha256: "deadbeef",
  dimensionsMm: { x: 50, y: 25, z: 10 },
  plateCount: null,
  thumbnailKey: null,
  extractedMetaJson: { triangleCount: 1200, volumeMm3: 4500 },
  licenseSpdx: "CC-BY-4.0",
  usageRights: "licensed",
  rightsHolder: "Studio Alpha",
  licenseGrantUrl: "https://example.com/merchant",
  licenseExpiresAt: null,
  commercialPrintsAllowed: true,
  createdAt: "2026-12-01T00:00:00.000Z",
};

describe("FileDetailDrawer layer preview", () => {
  it("shows a NAS thumbnail without controls that need the original", async () => {
    const file = { ...SAMPLE_FILE, nasSeenIn: "scan", thumbnailKey: "preview.webp" };
    vi.mocked(api.getFile).mockResolvedValue({ entry: file, children: [], licenseDocuments: [] });
    render(<QueryClientProvider client={new QueryClient()}>
      <FileDetailDrawer file={file} preferences={UserPreferencesSchema.parse({})} canWrite={true}
        onClose={vi.fn()} onSelectChild={vi.fn()} onNotify={vi.fn()} />
    </QueryClientProvider>);
    expect(await screen.findByText(/original file stays on your NAS/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: file.filename })).toHaveAttribute("src", api.fileThumbnailUrl(file.id));
    expect(screen.queryByTestId("three-viewer-stub")).toBeNull();
    expect(screen.queryByText(/Download|Open in OrcaSlicer/)).toBeNull();
  });

  it("opens a sliced 3MF as layers and keeps revision controls out of the viewer role", async () => {
    const sha256 = "a".repeat(64);
    const file = {
      ...SAMPLE_FILE, sha256, filename: "bracket.gcode.3mf", format: "3mf",
      extractedMetaJson: { gcode: { sha256, layerCount: 2, plates: [{}] } },
    };
    vi.mocked(api.getFile).mockResolvedValue({ entry: file, children: [], licenseDocuments: [] });
    vi.mocked(api.gcodePreview).mockResolvedValue({
      simplified: false,
      plates: [{ name: "Plate 1", info: { material: "PLA" }, layers: [
        { z: 0.2, lines: [[1, 1, 2, 2]] }, { z: 0.4, lines: [[1, 1, 3, 3]] },
      ] }],
    });
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    try {
      render(<QueryClientProvider client={new QueryClient()}>
        <FileDetailDrawer file={file} preferences={UserPreferencesSchema.parse({})} canWrite={false}
          onClose={vi.fn()} onSelectChild={vi.fn()} onNotify={vi.fn()} />
      </QueryClientProvider>);
      const slider = await screen.findByRole("slider", { name: /Layer 2 of 2/ });
      expect(api.gcodePreview).toHaveBeenCalledWith(file.id, sha256);
      expect(screen.queryByTestId("three-viewer-stub")).toBeNull();
      expect(screen.queryByText("Link to a Model Set")).toBeNull();
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "2D" }));
      expect(screen.getByLabelText("2D layer")).toBeInTheDocument();
      fireEvent.change(slider, { target: { value: "1" } });
      expect(screen.getByText(/Layer 1 of 2 · Z 0.2 mm/)).toBeInTheDocument();
    } finally {
      context.mockRestore();
    }
  });
});

describe("FileDetailDrawer rights & licensing UI", () => {
  it("renders separate usageRights, rightsHolder, and licenseSpdx fields and saves updates cleanly", async () => {
    vi.mocked(api.getFile).mockResolvedValue({ entry: SAMPLE_FILE, children: [], licenseDocuments: [] });
    updateFileMock.mockResolvedValue({ ...SAMPLE_FILE, rightsHolder: "Studio Beta" });

    const onNotify = vi.fn();
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <FileDetailDrawer
          file={SAMPLE_FILE}
          preferences={UserPreferencesSchema.parse({})}
          onClose={vi.fn()}
          onSelectChild={vi.fn()}
          onNotify={onNotify}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog", { name: "bracket.stl" })).toBeInTheDocument();
    expect(screen.getAllByText("Commercial License Held").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Holder: Studio Alpha")).toBeInTheDocument();
    expect(screen.getByLabelText("Workspace usage rights")).toBeInTheDocument();
    expect(screen.getByLabelText("License terms")).toBeInTheDocument();
    expect(document.querySelectorAll("select:not([aria-hidden='true'])")).toHaveLength(0);

    const holderInput = screen.getByLabelText(/Rights holder/i);
    expect(holderInput).toHaveValue("Studio Alpha");

    await user.clear(holderInput);
    await user.type(holderInput, "Studio Beta");
    await user.click(screen.getByRole("button", { name: "Save Rights" }));

    await waitFor(() => {
      expect(updateFileMock).toHaveBeenCalledWith("file-drawer-1", {
        usageRights: "licensed",
        rightsHolder: "Studio Beta",
        licenseSpdx: "CC-BY-4.0",
        licenseGrantUrl: "https://example.com/merchant",
        licenseExpiresAt: null,
      });
      expect(onNotify).toHaveBeenCalledWith("Rights & license saved");
    });
  });

  it("shows both passages without submitting or changing the rights form", async () => {
    const document = { id: "readme", path: "kit.zip / README.md" };
    vi.mocked(api.getFile).mockResolvedValue({ entry: SAMPLE_FILE, children: [], licenseDocuments: [document] });
    vi.mocked(api.reviewLicense).mockResolvedValue({
      document, usageRights: "unverified", licenseSpdx: "UNKNOWN", licenseGrantUrl: null, licenseExpiresAt: null,
      reason: "conflicting_terms", evidence: [
        { claim: "License terms", excerpt: "You can sell prints." },
        { claim: "Conflicting terms", excerpt: "Never sell prints." },
      ],
    });
    updateFileMock.mockClear();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FileDetailDrawer file={SAMPLE_FILE} preferences={UserPreferencesSchema.parse({})}
          onClose={vi.fn()} onSelectChild={vi.fn()} onNotify={vi.fn()} />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", { name: "Review license terms in kit.zip / README.md" });
    expect(api.reviewLicense).not.toHaveBeenCalled();
    await user.click(button);
    expect(await screen.findByText("You can sell prints.")).toBeInTheDocument();
    expect(screen.getByText("Never sell prints.")).toBeInTheDocument();
    expect(screen.getByText(/The terms conflict/)).toBeInTheDocument();
    expect(screen.getByDisplayValue("Studio Alpha")).toBeInTheDocument();
    expect(updateFileMock).not.toHaveBeenCalled();
  });

  it("routes STEP CAD files with a web .glb derivative and assembly parts to ThreeViewer", () => {
    const stepFile: FileEntryDto = {
      ...SAMPLE_FILE,
      id: "file-step-1",
      relativePath: "cad/gearbox.step",
      filename: "gearbox.step",
      format: "step",
      category: "cad",
      extractedMetaJson: {
        triangleCount: 2400,
        volumeMm3: 1450.25,
        webDerivativeKey: "derivatives/org-1/file-step-1.glb",
        partCount: 2,
        assemblyParts: [
          { id: "part-0", name: "Drive Flange", colorHex: "#3380e6", triangleCount: 1200 },
          { id: "part-1", name: "Retainer Ring", colorHex: "#e66633", triangleCount: 1200 },
        ],
        cadEval: { engine: "solidcraft", bodyCount: 2, totalFaces: 14, closed: true },
      },
    };
    vi.mocked(api.getFile).mockResolvedValue({ entry: stepFile, children: [], licenseDocuments: [] });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FileDetailDrawer
          file={stepFile}
          preferences={UserPreferencesSchema.parse({})}
          onClose={vi.fn()}
          onSelectChild={vi.fn()}
          onNotify={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const viewer = screen.getByTestId("three-viewer-stub");
    expect(viewer).toHaveAttribute("data-url", "/api/v1/files/file-step-1/derivative");
    expect(viewer).toHaveAttribute("data-format", "glb");
    expect(viewer).toHaveAttribute("data-part-count", "2");
    expect(screen.getByText("2 Parts")).toBeInTheDocument();
    expect(screen.getByText("SolidCraft CAD")).toBeInTheDocument();
  });
});
