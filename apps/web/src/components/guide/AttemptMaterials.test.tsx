import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Attempt } from "@enmesh/shared";
import { api } from "../../lib/api.js";
import { AttemptMaterials } from "./AttemptMaterials.js";

vi.mock("../../lib/api.js", () => ({ api: { listFilaments: vi.fn(), recordMaterials: vi.fn() } }));

const row: Attempt = {
  id: crypto.randomUUID(), buildId: crypto.randomUUID(), queueId: crypto.randomUUID(), fileId: crypto.randomUUID(),
  plate: "Gears", copies: 1, number: 1, status: "failed", updatedAt: "", createdAt: "", outputs: [], usable: [],
};

it("records multiple manual spools, distinguishes zero from blank and refreshes the build", async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  const refresh = vi.spyOn(client, "invalidateQueries");
  vi.mocked(api.listFilaments).mockResolvedValue({ items: [] });
  vi.mocked(api.recordMaterials).mockResolvedValue(row);
  render(<QueryClientProvider client={client}>
    <AttemptMaterials row={row} model="project" orgId="shop" disabled={false} currency={null} />
  </QueryClientProvider>);
  expect(api.listFilaments).not.toHaveBeenCalled();
  await user.click(screen.getByText("Record material"));
  await user.type(screen.getByLabelText("Spool name"), "Teal");
  await user.type(screen.getByLabelText("Actual grams"), "15.5");
  await user.type(screen.getByLabelText("Price per kg"), "0");
  await user.type(screen.getByLabelText("Currency code"), "eur");
  await user.click(screen.getByText("Add spool"));
  const second = screen.getAllByLabelText("Spool name")[1]!;
  await user.type(second, "teal");
  expect(screen.getByText("Save material")).toBeDisabled();
  await user.clear(second);
  await user.type(second, "Support");
  await user.click(screen.getByText("Save material"));
  await waitFor(() => expect(refresh).toHaveBeenCalledWith({ queryKey: ["guide", "shop", "project"] }));
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["filaments", "shop"] });
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["plate-plans", "shop"] });
  expect(api.recordMaterials).toHaveBeenCalledWith("project", row.buildId, {
    attemptId: row.id, currency: "EUR", deductStock: false, spools: [
      { filamentId: null, name: "Teal", grams: 15.5, pricePerKg: 0, source: "manual", wasteGrams: null },
      { filamentId: null, name: "Support", grams: null, pricePerKg: null, source: "manual", wasteGrams: null },
    ],
  });
});

it("shows the saved price to a viewer without loading current inventory", () => {
  vi.clearAllMocks();
  const materials = { currency: "USD", spools: [{ filamentId: null, name: "PLA", grams: 50, pricePerKg: 25 }] };
  render(<QueryClientProvider client={new QueryClient()}>
    <AttemptMaterials row={{ ...row, materials }} model="project" orgId="shop" disabled currency="USD" />
  </QueryClientProvider>);
  expect(screen.getByText("Attempt cost · 1.25 USD")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  expect(api.listFilaments).not.toHaveBeenCalled();
});
