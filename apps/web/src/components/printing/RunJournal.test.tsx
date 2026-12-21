import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Journal } from "@enmesh/shared";
import { RunJournal } from "./RunJournal.js";
import { apiFetch } from "../../lib/api.js";

vi.mock("../../lib/api.js", () => ({
  api: { platePreset: vi.fn() }, apiFetch: vi.fn(),
}));
const record: Journal["items"][number] = {
  key: "run:27775db7-fd8d-4104-a203-e5af6986c4d6", printerId: "a201bc13-8af5-4ba4-9e83-fbcf78283813",
  printerName: "Voron", date: "2026-12-21T10:00:00.000Z", filename: "gear.3mf", revision: "v2",
  material: "PETG", outcome: "failed", usable: 0, setup: { nozzle: "0.4", firmware: "1.3" },
  plan: null, originalNotes: null, seconds: 1800, estimatedSeconds: 1500, grams: 20,
  estimatedGrams: 18, wasteGrams: 20, cost: 0.8, currency: "USD",
  note: { tags: ["test"], notes: "", failure: "", fix: "", energyKwh: null, energySource: "estimated" },
  version: null, photos: [],
};
const data: Journal = { items: [record, { ...record, key: "run:52de7152-926d-414d-8afb-b8e7ecb10ee3",
  filename: "bracket.3mf", outcome: "done", note: { ...record.note, tags: ["release"] } }],
  printers: [{ id: record.printerId!, name: "Voron", disconnected: true }] };
it("filters history, shows saved print settings and records a failure note", async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === "/api/v1/run-journal") return data as never;
    return { saved: true } as never;
  });
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RunJournal orgId="shop" canWrite />
  </QueryClientProvider>);
  expect(await screen.findByText("gear.3mf")).toBeVisible();
  await user.type(screen.getByLabelText("Search print history"), "gear");
  expect(screen.queryByText("bracket.3mf")).toBeNull();
  expect(screen.getByText(/UTC · 1 record$/)).toBeVisible();
  await user.click(screen.getByText("gear.3mf"));
  expect(screen.getByText(/Setup at print time/)).toBeVisible();
  expect(screen.getByText("Firmware")).toBeVisible();
  expect(screen.getByText("1.3")).toBeVisible();
  await user.type(screen.getByLabelText("Failure reason"), "Warped corner");
  await user.click(screen.getByText("Save print notes"));
  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
    "/api/v1/run-journal/" + encodeURIComponent(record.key),
    expect.objectContaining({ method: "PUT", body: expect.stringContaining("Warped corner") }),
  ));
});

it("keeps the draft on conflict and fetches the current notes before retrying", async () => {
  const user = userEvent.setup();
  const version = crypto.randomUUID();
  const changed = { ...record, version, note: { ...record.note, notes: "A second maker", tags: ["fresh"] } };
  const edits: { version: string | null }[] = [];
  vi.mocked(apiFetch).mockImplementation(async (_path, init) => {
    if (!init?.body) return { ...data, items: [edits.length ? changed : record] } as never;
    edits.push(JSON.parse(String(init.body)));
    if (edits.length === 1) throw new Error("These notes changed.");
    return { saved: true } as never;
  });
  render(<QueryClientProvider client={new QueryClient()}>
    <RunJournal orgId="shop" canWrite />
  </QueryClientProvider>);
  await user.click(await screen.findByText("gear.3mf"));
  await user.type(screen.getByLabelText("Notes"), "My note");
  await user.type(screen.getByLabelText("Tags, separated by commas"), ", trial");
  await user.click(screen.getByText("Save print notes"));
  expect(await screen.findByText("These notes changed.")).toBeVisible();
  expect(screen.getByLabelText("Notes")).toHaveValue("My note");
  await user.click(screen.getByText("Reload current notes"));
  await waitFor(() => expect(screen.getByLabelText("Notes")).toHaveValue("A second maker"));
  expect(screen.getByLabelText("Tags, separated by commas")).toHaveValue("fresh");
  await user.click(screen.getByText("Save print notes"));
  await waitFor(() => expect(edits).toMatchObject([
    { version: null, note: { tags: ["test", "trial"] } }, { version },
  ]));
});
