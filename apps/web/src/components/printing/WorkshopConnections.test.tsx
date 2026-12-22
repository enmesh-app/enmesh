import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, apiFetch } from "../../lib/api.js";
import { WorkshopConnections } from "./WorkshopConnections.js";

vi.mock("../../lib/api.js", () => ({
  apiFetch: vi.fn(),
  api: { listApiKeys: vi.fn(), createApiKey: vi.fn(), revokeApiKey: vi.fn() },
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listApiKeys).mockResolvedValue({ items: [] });
  vi.mocked(apiFetch).mockResolvedValue({ available: false, items: [] } as never);
});

function show() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WorkshopConnections orgId="shop" />
  </QueryClientProvider>);
}

it("submits a named read key with only one event scope and hides its secret", async () => {
  vi.mocked(api.createApiKey).mockResolvedValue({ id: "key-1", key: "one-time-secret" } as never);
  show();
  await userEvent.type(screen.getByRole("textbox", { name: "Connection name" }), "Bench dashboard");
  await userEvent.click(screen.getByRole("button", { name: "Create read key" }));
  await waitFor(() => expect(api.createApiKey).toHaveBeenCalledWith("Bench dashboard", ["workshop-events:bed-cooled"]));
  expect(await screen.findByText("one-time-secret")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Hide key" }));
  expect(screen.queryByText("one-time-secret")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Connection name" })).toHaveValue("");
});

it("revokes a listed event key without displaying its secret", async () => {
  vi.mocked(api.listApiKeys).mockResolvedValue({ items: [
    { id: "key-2", name: "Bench display", scopes: ["workshop-events:low-stock"], keyPrefix: "ek_test" },
    { id: "other", name: "Printer control", scopes: ["printer:write"], keyPrefix: "other" },
  ] } as never);
  vi.mocked(api.revokeApiKey).mockResolvedValue({} as never);
  show();
  expect(await screen.findByText("Bench display")).toBeVisible();
  expect(screen.queryByText("Printer control")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Revoke Bench display" }));
  await waitFor(() => expect(api.revokeApiKey).toHaveBeenCalledWith("key-2"));
  expect(api.revokeApiKey).toHaveBeenCalledTimes(1);
});
