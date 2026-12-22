import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserPreferencesSchema } from "@enmesh/shared";

const defaultOrgId = "org-1";
const secondOrgId = "08d80728-2eb7-470f-84a0-fafe53a25731";
const capturedModelId = "cc6ce29e-8973-44f1-8902-76ba3877e1d0";
let selectedOrgId: string | null = null;
const modelSetRequests: Array<{ orgId: string | null; modelSetId?: string | null }> = [];

const mockState = vi.hoisted(() => ({
  files: [
    {
      id: "file-owned-1",
      orgId: "org-1",
      storageSourceId: "src-1",
      parentArchiveId: null,
      relativePath: "mounts/cable-clip.stl",
      innerPath: null,
      filename: "cable-clip.stl",
      format: "stl",
      category: "mesh",
      sizeBytes: 4096,
      sha256: "abc",
      dimensionsMm: { x: 42, y: 18, z: 12 },
      plateCount: null,
      thumbnailKey: null,
      extractedMetaJson: {},
      licenseSpdx: "ORIGINAL-OWNED",
      usageRights: "owned" as const,
      rightsHolder: "Workshop Original",
      licenseGrantUrl: null,
      licenseExpiresAt: null,
      commercialPrintsAllowed: true,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "file-licensed-2",
      orgId: "org-1",
      storageSourceId: "src-1",
      parentArchiveId: null,
      relativePath: "dragon.3mf",
      innerPath: null,
      filename: "dragon.3mf",
      format: "3mf",
      category: "mesh",
      sizeBytes: 8192,
      sha256: "def",
      dimensionsMm: { x: 120, y: 90, z: 65 },
      plateCount: 2,
      thumbnailKey: null,
      extractedMetaJson: {},
      licenseSpdx: "CC-BY-4.0",
      usageRights: "licensed" as const,
      rightsHolder: "Maker Studio",
      licenseGrantUrl: "https://example.com/license",
      licenseExpiresAt: null,
      commercialPrintsAllowed: true,
      createdAt: "2026-12-02T00:00:00.000Z",
    },
  ],
  modelSets: [
    {
      id: "ms-owned",
      name: "Owned Gridfinity Bin",
      description: "Custom CAD bin",
      creatorId: null,
      creatorName: null,
      coverThumbnailKey: null,
      sourceUrl: null,
      licenseSpdx: "ORIGINAL-OWNED",
      usageRights: "owned" as const,
      rightsHolder: "Self",
      licenseGrantUrl: null,
      licenseExpiresAt: null,
      commercialPrintsAllowed: true,
      attributionRequired: false,
      notes: null,
      itemCount: 1,
      tags: ["gridfinity"],
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "ms-licensed",
      name: "Licensed Flexi Dragon",
      description: "Merchant tier pack",
      creatorId: "cr-1",
      creatorName: "DragonForge",
      coverThumbnailKey: null,
      sourceUrl: null,
      licenseSpdx: "CC-BY-4.0",
      usageRights: "licensed" as const,
      rightsHolder: "DragonForge",
      licenseGrantUrl: null,
      licenseExpiresAt: null,
      commercialPrintsAllowed: true,
      attributionRequired: true,
      notes: null,
      itemCount: 3,
      tags: [],
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
    {
      id: "ms-personal",
      name: "Personal Desk Lamp",
      description: "Personal prints only",
      creatorId: null,
      creatorName: null,
      coverThumbnailKey: null,
      sourceUrl: null,
      licenseSpdx: "CC-BY-NC-4.0",
      usageRights: "personal_only" as const,
      rightsHolder: "Indie Designer",
      licenseGrantUrl: null,
      licenseExpiresAt: null,
      commercialPrintsAllowed: false,
      attributionRequired: true,
      notes: null,
      itemCount: 2,
      tags: [],
      updatedAt: "2026-12-03T00:00:00.000Z",
    },
    {
      id: "ms-unverified",
      name: "Unverified Raw Scan",
      description: "Needs rights verification",
      creatorId: null,
      creatorName: null,
      coverThumbnailKey: null,
      sourceUrl: null,
      licenseSpdx: "UNKNOWN",
      usageRights: "unverified" as const,
      rightsHolder: null,
      licenseGrantUrl: null,
      licenseExpiresAt: null,
      commercialPrintsAllowed: null,
      attributionRequired: false,
      notes: null,
      itemCount: 1,
      tags: [],
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
  ],
}));

const listFilesMock = vi.fn();

vi.mock("./lib/api.js", async () => {
  const actual = await vi.importActual<typeof import("./lib/api.js")>("./lib/api.js");
  return {
    ...actual,
    setActiveOrgId: vi.fn((id: string) => { selectedOrgId = id; }),
    subscribeLiveEvents: vi.fn(() => () => {}),
    api: {
      listCollections: vi.fn().mockResolvedValue({
        items: [{ id: "collection-stl", name: "STL files", isSmart: true }],
      }),
      getSetupStatus: vi.fn().mockResolvedValue({
        initialized: true,
        trustedProxyHeaders: false,
        allowedLibraryRoots: ["/library"],
        companionUrls: {},
      }),
      getMe: vi.fn(async () => ({
        user: {
          id: "u-1",
          email: "maker@enmesh.local",
          name: "Alex Maker",
          isInstanceAdmin: true,
          authMethod: "session",
        },
        activeOrgId: selectedOrgId ?? defaultOrgId,
        activeOrgRole: "owner",
        organizations: [
          { id: defaultOrgId, name: "Main Workshop", slug: "main", isPersonal: true, role: "owner" },
          { id: secondOrgId, name: "Capture Workshop", slug: "capture", isPersonal: false, role: "owner" },
        ],
        companionUrls: {},
      })),
      getProfile: vi.fn().mockResolvedValue({
        user: {
          id: "u-1",
          name: "Alex Maker",
          email: "maker@enmesh.local",
          image: null,
          bio: null,
          isInstanceAdmin: true,
          authMethod: "session",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        preferences: UserPreferencesSchema.parse({}),
      }),
      listFiles: (...args: unknown[]) => listFilesMock(...args),
      recentBuilds: vi.fn(async () => ({ items: [] })),
      guide: vi.fn(async () => ({
        builds: [], files: [mockState.files[0]], records: [{ version: 1, capturedAt: "2026-12-01",
          source: { url: "https://www.printables.com/model/123-test/comments", section: "replies", coverage: "partial",
            items: [{ kind: "reply", id: "1", text: "Yes", question: "Use the small one?", reviewContext: true }] } }],
      })),
      listModelSets: vi.fn(async ({ modelSetId }: { modelSetId?: string | null }) => {
        modelSetRequests.push({ orgId: selectedOrgId, modelSetId });
        if (modelSetId === capturedModelId && selectedOrgId === secondOrgId) {
          return { items: [{ ...mockState.modelSets[0], id: capturedModelId, name: "Captured Bracket" }] };
        }
        return { items: modelSetId ? [] : mockState.modelSets };
      }),
      listStorageSources: vi.fn().mockResolvedValue({
        items: [
          {
            id: "src-1",
            orgId: "org-1",
            name: "Managed Inbox",
            kind: "local_rw",
            isManagedInbox: true,
            configJson: { rootPath: "/data" },
            lastScannedAt: null,
            fileCount: 2,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
      listTags: vi.fn().mockResolvedValue({ items: [] }),
      listCreators: vi.fn().mockResolvedValue({ items: [] }),
      listJobs: vi.fn().mockResolvedValue({ items: [] }),
      fileThumbnailUrl: (id: string) => `/api/v1/files/${id}/thumbnail`,
      fileDownloadUrl: (id: string) => `/api/v1/files/${id}/download`,
    },
  };
});

import { App } from "./App.js";
import { subscribeLiveEvents } from "./lib/api.js";

function renderApp(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

describe("App catalog search and three-part rights badges", () => {
  beforeEach(() => {
    selectedOrgId = null;
    modelSetRequests.length = 0;
    window.history.replaceState(null, "", "/");
    listFilesMock.mockImplementation(async (params?: { q?: string; collectionId?: string | null }) => {
      const q = (params?.q ?? "").toLowerCase();
      const filtered = mockState.files.filter((f) => {
        if (params?.collectionId === "collection-stl") return f.format === "stl";
        if (!q) return true;
        if (q.includes("format:stl")) return f.format === "stl";
        return f.filename.toLowerCase().includes(q);
      });
      return { items: filtered, total: filtered.length };
    });
  });

  it("closes Hub navigation on Escape and when a maker chooses a view", async () => {
    const user = userEvent.setup();
    renderApp();
    const toggle = await screen.findByRole("button", { name: "Hub navigation" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // A pointer click in WebKit need not focus the button.
    act(() => toggle.click());
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: /Virtual Model Sets/ }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("refreshes the matching slice after processing finishes without a thumbnail", async () => {
    const client = new QueryClient();
    const key = ["file-detail", "slice"];
    client.setQueryData(key, { entry: { id: "slice" } });
    client.setQueryData(["file-detail", "other"], {});
    vi.mocked(subscribeLiveEvents).mockClear();
    renderApp(client);
    await waitFor(() => expect(subscribeLiveEvents).toHaveBeenCalled());
    const emit = vi.mocked(subscribeLiveEvents).mock.calls.at(-1)![0];
    act(() => emit({ type: "job.completed", orgId: defaultOrgId, fileEntryId: "slice", timestamp: new Date().toISOString() }));
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["file-detail", "other"])?.isInvalidated).toBe(false);
  });

  it("opens a captured Model Set after selecting its workspace", async () => {
    window.history.replaceState(null, "", `/?tab=model-sets&modelSetId=${capturedModelId}&org_id=${secondOrgId}`);
    renderApp();

    expect(await screen.findByRole("heading", { name: "Captured Bracket" })).toBeInTheDocument();
    expect(modelSetRequests).toEqual([{ orgId: secondOrgId, modelSetId: capturedModelId }]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Build guide" }));
    expect(await screen.findByText("partial")).toBeVisible();
    await user.click(screen.getByText(/Designer replies · 1/));
    expect(screen.getByText(/Question for context only/)).toBeVisible();
    for (const link of screen.getAllByRole("link", { name: /Designer reply/ })) {
      expect(link).toHaveAttribute("rel", "noreferrer");
    }
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens a saved Smart Collection from the sidebar after leaving it", async () => {
    const user = userEvent.setup();
    renderApp();

    const allFiles = await screen.findByRole("button", { name: /All Catalog Files/ });
    const collection = await screen.findByRole("button", { name: "STL files" });
    expect(await screen.findByText("dragon.3mf")).toBeInTheDocument();

    for (let visit = 0; visit < 2; visit++) {
      await user.click(collection);
      expect(collection).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => {
        expect(listFilesMock).toHaveBeenCalledWith(
          expect.objectContaining({ collectionId: "collection-stl" }),
        );
        expect(screen.getByText("cable-clip.stl")).toBeInTheDocument();
        expect(screen.queryByText("dragon.3mf")).not.toBeInTheDocument();
      });
      await user.click(allFiles);
      expect(await screen.findByText("dragon.3mf")).toBeInTheDocument();
    }
  });

  it("renders catalog items with rights badges and updates api.listFiles on search and format toggle", async () => {
    const user = userEvent.setup();
    renderApp();

    await waitFor(() => {
      expect(screen.getByText("cable-clip.stl")).toBeInTheDocument();
      expect(screen.getByText("dragon.3mf")).toBeInTheDocument();
    });

    // Rights badges keep distinct Owned vs Licensed labels (not a boolean flag)
    expect(screen.getByText("Owned")).toBeInTheDocument();
    expect(screen.getByText("Licensed")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Search catalog");
    await user.type(searchInput, "dragon");

    await waitFor(() => {
      expect(listFilesMock).toHaveBeenCalledWith(expect.objectContaining({ q: "dragon" }));
      expect(screen.queryByText("cable-clip.stl")).not.toBeInTheDocument();
      expect(screen.getByText("dragon.3mf")).toBeInTheDocument();
    });

    await user.clear(searchInput);
    await user.click(screen.getByRole("button", { name: "stl" }));

    await waitFor(() => {
      expect(listFilesMock).toHaveBeenCalledWith(expect.objectContaining({ q: "format:stl" }));
    });
  });

  it("renders Virtual Model Sets with all three-part usage rights taxonomy badges", async () => {
    const user = userEvent.setup();
    renderApp();

    const modelSetsTab = await screen.findByRole("button", { name: /Virtual Model Sets/i });
    await user.click(modelSetsTab);

    await waitFor(() => {
      expect(screen.getByText("Owned Gridfinity Bin")).toBeInTheDocument();
      expect(screen.getByText("Licensed Flexi Dragon")).toBeInTheDocument();
      expect(screen.getByText("Personal Desk Lamp")).toBeInTheDocument();
      expect(screen.getByText("Unverified Raw Scan")).toBeInTheDocument();
    });

    expect(screen.getByText("Owned")).toBeInTheDocument();
    expect(screen.getByText("Licensed")).toBeInTheDocument();
    expect(screen.getByText("Personal")).toBeInTheDocument();
    expect(screen.getByText("Unverified")).toBeInTheDocument();
    expect(screen.getAllByText("DragonForge").length).toBeGreaterThanOrEqual(2);
  });
});
