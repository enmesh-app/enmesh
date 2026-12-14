import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserPreferencesSchema } from "@enmesh/shared";
import { SettingsView } from "./SettingsView.js";

const mockFns = vi.hoisted(() => ({
  createApiKey: vi.fn(),
  createIntegration: vi.fn(),
  updatePreferences: vi.fn(),
}));

vi.mock("../lib/api.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/api.js")>("../lib/api.js");
  return {
    ...actual,
    api: {
      getProfile: vi.fn().mockResolvedValue({
        user: {
          id: "u-1",
          name: "Alex Maker",
          email: "maker@enmesh.local",
          image: null,
          bio: "",
          isInstanceAdmin: true,
          authMethod: "session",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        preferences: UserPreferencesSchema.parse({}),
      }),
      updatePreferences: (...args: unknown[]) => mockFns.updatePreferences(...args),
      listApiKeys: vi.fn().mockResolvedValue({ items: [] }),
      createApiKey: (...args: unknown[]) => mockFns.createApiKey(...args),
      revokeApiKey: vi.fn(),
      listIntegrations: vi.fn().mockResolvedValue({ items: [] }),
      createIntegration: (...args: unknown[]) => mockFns.createIntegration(...args),
      testIntegration: vi.fn(),
      deleteIntegration: vi.fn(),
    },
  };
});

function renderSettings(initialSection: "preferences" | "integrations" | "api-keys", onNotify = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SettingsView
        initialSection={initialSection}
        sources={[]}
        jobs={[]}
        onBack={vi.fn()}
        onNotify={onNotify}
        onOrgCreated={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("SettingsView forms and Radix primitives", () => {
  beforeEach(() => {
    mockFns.updatePreferences.mockResolvedValue({
      preferences: UserPreferencesSchema.parse({ viewerShowGrid: false }),
    });
    mockFns.createApiKey.mockResolvedValue({
      id: "key-1",
      name: "Enmesh Studio Local",
      keyPrefix: "enm_1234",
      scopes: ["read", "write", "upload"],
      createdAt: "2026-12-06T00:00:00.000Z",
      key: "enm_secret_generated_token",
    });
    mockFns.createIntegration.mockResolvedValue({
      id: "int-1",
      orgId: "org-1",
      kind: "printbuddy",
      name: "Workshop Printbuddy",
      baseUrl: "http://localhost:8000",
      enabled: true,
      apiKeyConfigured: false,
      configJson: {},
      createdAt: "2026-12-06T00:00:00.000Z",
    });
  });

  it("renders Preferences controls with zero native <select> elements and saves updates", async () => {
    const user = userEvent.setup();
    const onNotify = vi.fn();
    renderSettings("preferences", onNotify);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Save Preferences" })).toBeInTheDocument();
    });
    expect(document.querySelectorAll("select:not([aria-hidden='true'])")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Save Preferences" }));

    await waitFor(() => {
      expect(mockFns.updatePreferences).toHaveBeenCalledTimes(1);
      expect(onNotify).toHaveBeenCalledWith("Preferences saved");
    });
  });

  it("creates an API key and displays the one-time token banner", async () => {
    const user = userEvent.setup();
    const onNotify = vi.fn();
    renderSettings("api-keys", onNotify);

    expect(document.querySelectorAll("select:not([aria-hidden='true'])")).toHaveLength(0);
    await user.type(screen.getByLabelText("Key label"), "Enmesh Studio Local");
    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    await waitFor(() => {
      expect(mockFns.createApiKey).toHaveBeenCalledWith("Enmesh Studio Local", ["read", "write", "upload"]);
      expect(screen.getByText("enm_secret_generated_token")).toBeInTheDocument();
      expect(onNotify).toHaveBeenCalledWith("API key created");
    });
  });

  it.each([
    ["Read Only", ["read"]],
    ["Write & Upload", ["upload", "write"]],
  ] as const)("grants the permissions named by %s", async (label, scopes) => {
    const user = userEvent.setup();
    renderSettings("api-keys");
    await user.type(screen.getByLabelText("Key label"), "Workshop");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: label }));
    await user.click(screen.getByRole("button", { name: "Create API Key" }));
    await waitFor(() => expect(mockFns.createApiKey).toHaveBeenCalledWith("Workshop", scopes));
  });

  it("creates a dedicated NAS key with a library label", async () => {
    const user = userEvent.setup();
    renderSettings("api-keys");
    await user.type(screen.getByLabelText("Key label"), "Workshop");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "NAS sync only" }));
    expect(screen.getByText(/Originals stay on the NAS/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create API Key" }));
    await waitFor(() => expect(mockFns.createApiKey).toHaveBeenCalledWith("Workshop", ["nas:sync"]));
  });

  it("submits the Integrations form with expected payload", async () => {
    const user = userEvent.setup();
    const onNotify = vi.fn();
    renderSettings("integrations", onNotify);

    expect(document.querySelectorAll("select:not([aria-hidden='true'])")).toHaveLength(0);
    await user.type(screen.getByPlaceholderText("Workshop server…"), "Workshop Printbuddy");
    await user.type(screen.getByPlaceholderText("https://workshop.example.com"), "http://localhost:8000");
    await user.click(screen.getByRole("button", { name: "Save Integration" }));

    await waitFor(() => {
      expect(mockFns.createIntegration).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "printbuddy",
          name: "Workshop Printbuddy",
          baseUrl: "http://localhost:8000",
        }),
      );
    });
  });
});
