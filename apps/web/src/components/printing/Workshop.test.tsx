import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkshopPrinter, WorkshopSnapshot } from "@enmesh/shared";
import { api, type QueueItemDto } from "../../lib/api.js";
import { Workshop } from "./Workshop.js";
import { describePrinter, matchesView, workshopRows } from "./workshop-status.js";

vi.mock("../../lib/api.js", () => ({
  api: { workshop: vi.fn(), listPrintQueue: vi.fn(), saveWorkshopViews: vi.fn() },
}));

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
});
