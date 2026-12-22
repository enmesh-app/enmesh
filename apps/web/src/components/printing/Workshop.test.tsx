import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkshopPrinter, WorkshopSnapshot } from "@enmesh/shared";
import { api, apiFetch, type QueueItemDto } from "../../lib/api.js";
import { Workshop } from "./Workshop.js";
import { describePrinter, matchesView, workshopRows } from "./workshop-status.js";

vi.mock("../../lib/api.js", () => ({
  apiFetch: vi.fn(),
  api: { workshop: vi.fn(), listPrintQueue: vi.fn(), saveWorkshopViews: vi.fn() },
}));
vi.mock("./WorkshopCamera.js", () => ({ WorkshopCamera: () => null }));
vi.mock("./AlertDelivery.js", () => ({ AlertDelivery: () => null }));

const build = { modelSetId: "model", buildId: "build", name: "Rover", plate: "Plate 10 of 20", queueId: "queue" };
const queued = { id: "queue", status: "printing", dispatchState: "started", dispatchPrinterId: "0", build } as QueueItemDto;

function snapshot(): WorkshopSnapshot {
  const printers = Array.from({ length: 12 }, (_, i): WorkshopPrinter => ({
    id: String(i), name: i < 2 ? "Core XY" : "Machine " + i,
    kind: (["moonraker", "prusalink", "bambu"] as const)[i % 3]!,
    profile: { nickname: "Bench " + i, group: i < 2 ? "Garage" : "Loft", nozzle: i ? "0.4 mm" : "0.6 mm" },
    status: { state: "ready" },
  }));
  const first = printers[0]!;
  first.status = { state: "offline" };
  first.profile.mode = "stored";
  first.openJobs = 2;
  first.lastGood = { state: "printing", progress: 0.57, layer: 112, remainingSeconds: 60 };
  first.lastGoodAt = new Date().toISOString();
  first.lastSuccess = { id: "old", printerId: first.id, filename: "chassis.gcode", state: "complete",
    startedAt: first.lastGoodAt, lastSeenAt: first.lastGoodAt, endedAt: first.lastGoodAt,
    queueId: null, reviewedAt: first.lastGoodAt, outcome: "done", setup: { nozzle: "0.4 mm", firmware: "Klipper" } };
  printers[1]!.status = { state: "printing", nozzleC: 217, remainingSeconds: 80 };
  printers[2]!.status = { state: "offline" };
  printers[2]!.profile.mode = "repair";
  return { printers, preferences: { pins: ["4"], views: [{ name: "Upstairs", mode: "all", search: "Loft" }] },
    canManage: true, unresolved: [] };
}

function show(wall = false, canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(api.workshop).mockResolvedValue(snapshot());
  vi.mocked(api.listPrintQueue).mockResolvedValue({ items: [queued] });
  const onBuild = vi.fn();
  render(<QueryClientProvider client={client}><Workshop orgId="org" canWrite={canWrite} onBack={vi.fn()}
    onQueue={vi.fn()} onBuild={onBuild} wall={wall} setWall={vi.fn()} /></QueryClientProvider>);
  return onBuild;
}

describe("personal workshop", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    vi.mocked(apiFetch).mockResolvedValue({ settings: { defaults: { events: [], channels: [] }, rules: [], quiet: null }, incidents: [] });
  });
  it("keeps unresolved work ahead of pins, and searches changed hardware and previous setups", () => {
    const { printers } = snapshot();
    const rows = workshopRows(printers, [queued], ["4"]);
    expect(rows.slice(0, 3).map(row => row.printer.id)).toEqual(["0", "1", "4"]);
    expect(rows.find(row => row.mode === "repair")?.attention).toBe(false);
    expect(rows.filter(row => matchesView(row, { mode: "all", search: "Core 0.6 Klipper Rover" }, [])))
      .toEqual([rows[0]]);
    expect(rows[0]?.changed).toEqual(["nozzle", "firmware"]);
  });

  it("ages a cached active print even if no more status updates arrive", () => {
    const p = snapshot().printers[1]!;
    p.polledAt = new Date(0).toISOString();
    p.lastGood = p.status;
    expect(describePrinter(p, undefined, 10)).toMatchObject({ active: true, stale: false });
    expect(describePrinter(p, undefined, 91_000)).toMatchObject({ active: false, attention: true, stale: true });
  });

  it("keeps a stored printer's uncertain plate reachable from a different saved group", async () => {
    const open = show();
    fireEvent.click(await screen.findByRole("button", { name: "Upstairs" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Bench 0 needs attention/);
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    const row = within(screen.getByRole("listitem", { name: "Bench 0" }));
    expect(row.getByText(/57% · stale/)).toBeVisible();
    expect(row.queryByText(/min left/)).toBeNull();
    expect(row.getByText(/Plate 10 of 20/)).toBeVisible();
    expect(row.getByText(/Last success · chassis.gcode/)).toBeVisible();
    fireEvent.click(row.getByRole("button", { name: "Open build" }));
    expect(open).toHaveBeenCalledWith("model", "build", "Rover");
  });

  it("shows only the exit action on the wall", async () => {
    show(true);
    expect(await screen.findByText("12 printers", { exact: false })).toBeVisible();
    expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual(["Exit wall display"]);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/Est. 2 min left/)).toBeVisible();
  });

  it("lets viewers inspect history without changing the setup or preferences", async () => {
    show(false, false);
    expect(await screen.findByRole("button", { name: "Job history for Bench 0" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^(Edit |Pin |Save view)/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("names every printer in a grouped incident and opens its exact job", async () => {
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === "/api/v1/workshop/alerts") return { settings: { defaults: { events: [], channels: [] }, rules: [], quiet: null },
        incidents: [{ id: "incident-1", kind: "offline", openedAt: "2026-12-20T10:00:00Z", acknowledgedAt: null,
          mutedUntil: null, events: [
            { id: "event-1", kind: "offline", at: "2026-12-20T10:00:00Z", printerId: "0", name: "Core XY", jobId: "job-1", filename: "same.gcode", incidentId: "incident-1" },
            { id: "event-2", kind: "offline", at: "2026-12-20T10:00:01Z", printerId: "1", name: "Core XY", jobId: "job-2", filename: "same.gcode", incidentId: "incident-1" },
          ] }] } as never;
      if (path === "/api/v1/workshop/printers/0/jobs/job-1") return { id: "job-1", printerId: "0", filename: "same.gcode",
        state: "unknown", startedAt: "2026-12-20T09:00:00Z", lastSeenAt: "2026-12-20T10:00:00Z", setup: {} } as never;
      return { items: [] } as never;
    });
    show();
    const alerts = await screen.findByRole("region", { name: "Workshop alerts" });
    expect(await within(alerts).findByText("Bench 0, Bench 1")).toBeVisible();
    fireEvent.click(within(alerts).getByRole("button", { name: "Bench 0 · same.gcode" }));
    expect(await screen.findByText("Linked print")).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith("/api/v1/workshop/printers/0/jobs/job-1");
  });

  it("saves opt-in defaults and quiet hours for a manager", async () => {
    vi.mocked(apiFetch).mockImplementation(async path => path === "/api/v1/workshop/alerts"
      ? { settings: { defaults: { events: ["paused"], channels: [] }, rules: [], quiet: null }, incidents: [] } as never
      : { defaults: { events: ["paused"], channels: ["email"] }, rules: [], quiet: null } as never);
    show();
    const rules = await screen.findByRole("button", { name: "Alert rules" });
    await waitFor(() => expect(rules).toBeEnabled());
    fireEvent.click(rules);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Email" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pause delivery during quiet hours" }));
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/v1/workshop/alerts/settings", expect.objectContaining({
      method: "PUT", body: expect.stringContaining('"email"'),
    })));
  });

  it("opens a single linked incident by its authorized incident and job IDs", async () => {
    window.history.replaceState({}, "", "/?tab=workshop&org_id=org&incident=linked");
    const linked = { id: "linked", kind: "error", openedAt: "2026-12-20T10:00:00Z", acknowledgedAt: "2026-12-20T10:05:00Z",
      mutedUntil: null, events: [{ id: "event", kind: "error", at: "2026-12-20T10:00:00Z", printerId: "0",
        name: "Core XY", jobId: "exact-job", filename: "shared.gcode", incidentId: "linked" }] };
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path === "/api/v1/workshop/alerts") return { settings: { defaults: { events: [], channels: [] }, rules: [], quiet: null }, incidents: [] } as never;
      if (path === "/api/v1/workshop/alerts/linked") return linked as never;
      if (path === "/api/v1/workshop/printers/0/jobs/exact-job") return { id: "exact-job", printerId: "0", filename: "shared.gcode",
        state: "unknown", startedAt: "2026-12-20T09:00:00Z", lastSeenAt: "2026-12-20T10:00:00Z", setup: {} } as never;
      return { items: [] } as never;
    });
    show();
    expect(await screen.findByText("Linked print")).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith("/api/v1/workshop/alerts/linked");
    expect(apiFetch).toHaveBeenCalledWith("/api/v1/workshop/printers/0/jobs/exact-job");
    expect(screen.getByText(/Acknowledged/)).toBeVisible();
  });
});
