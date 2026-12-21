import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/api.js";
import { Maintenance } from "./Maintenance.js";

vi.mock("../../lib/api.js", () => ({ apiFetch: vi.fn() }));
const base = "/api/v1/workshop/maintenance";
it("submits the schedule and gates service completion on every checklist item", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  vi.mocked(apiFetch).mockImplementation(async (path, init) => {
    if (init?.method === "POST") {
      calls.push(path);
      return { id: "schedule" } as never;
    }
    return { printers: [{ id: "printer", name: "Workshop" }], logs: [], dueCount: 1, schedules: [
      { id: "schedule", printerId: "printer", due: true, name: "Clean", checklist: ["Brush", "Test flow"],
        parts: [], consumables: [], reasons: ["Print hours"], hoursSinceService: 10, gramsSinceService: 50 },
    ] } as never;
  });
  render(<QueryClientProvider client={new QueryClient()}>
    <Maintenance orgId="shop" canManage />
  </QueryClientProvider>);
  await user.type(await screen.findByLabelText("Name"), "Check belts");
  await user.type(screen.getByLabelText("Print hours"), "50");
  await user.click(screen.getByText("Add reminder"));
  await waitFor(() => expect(calls).toEqual([base + "/schedules"]));
  await user.click(screen.getByText("Log service"));
  await user.type(screen.getByLabelText("Notes"), "Cleaned");
  await user.click(screen.getByLabelText("Brush"));
  expect(screen.getByText("Save entry")).toBeDisabled();
  await user.click(screen.getByLabelText("Test flow"));
  await user.click(screen.getByText("Save entry"));
  await waitFor(() => expect(calls).toEqual([base + "/schedules", base + "/logs"]));
});
