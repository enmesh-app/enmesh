import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api.js";
import { PrinterFleet } from "./PrinterFleet.js";

vi.mock("../../lib/api.js", () => ({
  api: { listPrinters: vi.fn(), printerStatus: vi.fn(), removePrinter: vi.fn(), syncInventory: vi.fn(), testFilaMan: vi.fn(), addPrinter: vi.fn(),
    testPrinter: vi.fn(), reconnectPrinter: vi.fn(), setPrinterGrants: vi.fn(), checkPrinter: vi.fn(), controlPrinter: vi.fn(), reconcilePrinter: vi.fn() },
}));

function renderFleet(inventory = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PrinterFleet orgId="workshop" inventory={inventory} /></QueryClientProvider>);
  return client;
}

describe("Print Queue printer status", () => {
  it("keeps a disconnected printer visible without polling it", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [{
      id: "old", name: "Core One", kind: "octoprint",
      control: { version: "v1", disconnected: true, supported: [], allowed: [], enabled: false },
    }], setup: { storageReady: true, availableOrigins: ["http://10.0.0.5"], bambuOrigins: [], spoolmanOrigins: [] } });
    renderFleet();
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
    expect(screen.getByText(/History kept/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
    expect(api.printerStatus).not.toHaveBeenCalled();
  });

  it("tests a printer before saving and keeps controls off on a new connection", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [],
      setup: { storageReady: true, availableOrigins: ["http://10.0.0.6"], bambuOrigins: [], spoolmanOrigins: [] } });
    vi.mocked(api.testPrinter).mockResolvedValue({ state: "idle" });
    renderFleet();
    fireEvent.click(await screen.findByRole("button", { name: "Connect printer" }));
    fireEvent.change(screen.getByPlaceholderText("Workshop printer"), { target: { value: "Core Two" } });
    fireEvent.click(screen.getByRole("button", { name: "Test printer connection" }));
    expect(await screen.findByText(/Device reports Idle/)).toBeInTheDocument();
    expect(api.testPrinter).toHaveBeenCalledWith(expect.objectContaining({
      kind: "moonraker", origin: "http://10.0.0.6", name: "Core Two",
    }));
    expect(api.addPrinter).not.toHaveBeenCalled();
  });

  it("shows supported controls and asks for a fresh job check before an action", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [{
      id: "printer", name: "Small Prusa", kind: "prusalink",
      control: { version: "v1", disconnected: false, enabled: true, supported: ["upload", "start", "pause", "resume", "cancel"],
        allowed: ["pause", "resume", "cancel"], grants: { owner: ["pause", "resume", "cancel"], admin: [] } },
    }], setup: { storageReady: true, availableOrigins: [], bambuOrigins: [], spoolmanOrigins: [] } });
    vi.mocked(api.printerStatus).mockResolvedValue({ state: "printing", jobId: "42" });
    vi.mocked(api.checkPrinter).mockResolvedValue({
      status: { state: "printing", jobId: "42", filename: "plate.gcode" }, version: "v1",
      checkedAt: new Date().toISOString(), history: [],
    });
    renderFleet();
    fireEvent.click(await screen.findByRole("button", { name: "Controls and history" }));
    expect(screen.getByText(/Object exclusion · Unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByText(/Pause printing job 42 · plate.gcode on Small Prusa/)).toBeInTheDocument();
    expect(api.controlPrinter).not.toHaveBeenCalled();
  });
  it("makes no status requests without a connection", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [] });
    const client = renderFleet();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(api.printerStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Printer status" })).toBeNull();
  });

  it("only imports inventory on demand and never polls Spoolman as a printer", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({
      items: [{ id: "one", name: "Printer", kind: "bambu" }, { id: "two", name: "Warehouse", kind: "spoolman" }],
      setup: { storageReady: true, availableOrigins: [], bambuOrigins: [], spoolmanOrigins: [] },
    });
    vi.mocked(api.syncInventory).mockResolvedValue({ synced: 2 });
    const client = renderFleet(true);
    const sync = await screen.findByRole("button", { name: "Sync now" });
    expect(screen.queryByText("Printer")).toBeNull();
    expect(api.syncInventory).not.toHaveBeenCalled();
    const refresh = vi.spyOn(client, "invalidateQueries");
    fireEvent.click(sync);
    expect(await screen.findByText("Active spools synced · 2")).toBeInTheDocument();
    expect(api.syncInventory).toHaveBeenCalledWith("two");
    expect(refresh).toHaveBeenCalledWith({ queryKey: ["filaments", "workshop"] });
    expect(api.printerStatus).not.toHaveBeenCalled();
  });

  it("tests the FilaMan plugin without asking for a key, saving or syncing", async () => {
    const origin = "http://192.168.1.45:8000";
    vi.mocked(api.listPrinters).mockResolvedValue({
      items: [], setup: { storageReady: false, availableOrigins: [], bambuOrigins: [], spoolmanOrigins: [origin] },
    });
    vi.mocked(api.testFilaMan).mockRejectedValueOnce(new Error("Enable the plugin.")).mockResolvedValue({ active: 101 });
    vi.mocked(api.syncInventory).mockClear();
    renderFleet(true);
    fireEvent.click(await screen.findByRole("button", { name: "Connect FilaMan" }));
    expect(screen.getByText(/Install and enable Spoolman API/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/key/i)).toBeNull();
    const test = screen.getByRole("button", { name: "Test connection" });
    fireEvent.click(test);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enable the plugin.");
    fireEvent.click(test);
    expect(await screen.findByText(/101 active spools/)).toBeInTheDocument();
    expect(vi.mocked(api.testFilaMan).mock.calls[0]?.[0]).toBe(origin);
    expect(api.addPrinter).not.toHaveBeenCalled();
    expect(api.syncInventory).not.toHaveBeenCalled();
  });

  it("shows the last successful FilaMan sync to viewers without management or polling", async () => {
    const lastSyncedAt = "2026-11-20T04:05:06.000Z";
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [
      { id: "inventory", name: "Shelf", kind: "filaman", lastSyncedAt },
    ] });
    renderFleet(true);
    expect((await screen.findByText(/Last sync/)).querySelector("time")).toHaveAttribute("datetime", lastSyncedAt);
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.printerStatus).not.toHaveBeenCalled();
  });

  it("shows independent readings, hides management for viewers and clears stale progress", async () => {
    vi.mocked(api.listPrinters).mockResolvedValue({ items: [
      { id: "one", name: "Workshop", kind: "moonraker" }, { id: "two", name: "Garage", kind: "prusalink" },
      { id: "three", name: "Warehouse", kind: "spoolman" },
    ] });
    vi.mocked(api.printerStatus).mockResolvedValueOnce({ state: "paused", progress: 0.42, filename: "bracket.gcode" })
      .mockResolvedValueOnce({ state: "offline" }).mockRejectedValueOnce(new Error("Connection lost"));
    const client = renderFleet();
    expect(await screen.findByText("Paused")).toBeInTheDocument();
    expect(await screen.findByText("Offline")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Workshop print progress" })).toHaveAttribute("aria-valuenow", "42");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Warehouse")).toBeNull();
    expect(api.printerStatus).toHaveBeenCalledTimes(2);
    await client.invalidateQueries({ queryKey: ["printer-status", "workshop", "one"] });
    expect(await screen.findByText("Status unavailable")).toBeInTheDocument();
    expect(screen.queryByText("bracket.gcode")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
