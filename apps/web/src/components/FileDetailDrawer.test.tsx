import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UserPreferencesSchema } from "@enmesh/shared";
import type { FileEntryDto } from "../lib/api.js";

const updateFileMock = vi.fn();

vi.mock("./ThreeViewer.js", () => ({
  ThreeViewer: ({ url, format }: { url: string; format: string }) => (
    <div data-testid="three-viewer-stub" data-url={url} data-format={format} />
  ),
}));

vi.mock("../lib/api.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/api.js")>("../lib/api.js");
  return {
    ...actual,
    api: {
      getFile: vi.fn(),
      updateFile: (...args: unknown[]) => updateFileMock(...args),
      listIntegrations: vi.fn().mockResolvedValue({ items: [] }),
      fileDownloadUrl: (id: string) => `/api/v1/files/${id}/download`,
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

describe("FileDetailDrawer rights & licensing UI", () => {
  it("renders separate usageRights, rightsHolder, and licenseSpdx fields and saves updates cleanly", async () => {
    vi.mocked(api.getFile).mockResolvedValue({ entry: SAMPLE_FILE, children: [] });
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
});
