import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api.js";
import { PrinterFleet } from "./PrinterFleet.js";

vi.mock("../../lib/api.js", () => ({
  api: { listPrinters: vi.fn(), printerStatus: vi.fn(), removePrinter: vi.fn(), syncSpoolman: vi.fn() },
}));

function renderFleet(inventory = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PrinterFleet orgId="workshop" inventory={inventory} /></QueryClientProvider>);
  return client;
}

describe("Print Queue printer status", () => {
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
    vi.mocked(api.syncSpoolman).mockResolvedValue({ synced: 2 });
    const client = renderFleet(true);
    const sync = await screen.findByRole("button", { name: "Sync now" });
    expect(screen.queryByText("Printer")).toBeNull();
    expect(api.syncSpoolman).not.toHaveBeenCalled();
    const refresh = vi.spyOn(client, "invalidateQueries");
    fireEvent.click(sync);
    expect(await screen.findByText("Active spools synced · 2")).toBeInTheDocument();
    expect(api.syncSpoolman).toHaveBeenCalledWith("two");
    expect(refresh).toHaveBeenCalledWith({ queryKey: ["filaments", "workshop"] });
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
