import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api, type QueueItemDto } from "../../lib/api.js";
import { DispatchDialog } from "./DispatchDialog.js";

vi.mock("../../lib/api.js", () => ({
  api: { dispatchPrint: vi.fn(), resolveDispatch: vi.fn(), checkPrinter: vi.fn() },
}));

const item: QueueItemDto = {
  id: "job", filename: "spacer.gcode", fileEntryId: "file", dispatchSha256: "a".repeat(64),
  dispatchRecoverable: false, dispatchVersion: "version", dispatchState: null, dispatchPrinterName: null, dispatchAt: null, dispatchPrinterId: null,
  quantity: 1, completedCount: 0, status: "queued", notes: null, modelName: null, modelSetId: null, batchId: null,
  filamentId: null, filamentName: null, filamentColor: null, filamentMaterial: null,
};

function open(row = item) {
  const onClose = vi.fn();
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>
    <DispatchDialog item={row} orgId="workspace" onClose={onClose}
      printers={[{ id: "one", name: "Workshop", kind: "moonraker", dispatchOrigin: "https://printer.lan",
        control: { version: "printer-version", disconnected: false, enabled: true,
          supported: ["upload", "start"], allowed: ["upload", "start"] } }]} />
  </QueryClientProvider>);
  return onClose;
}

beforeEach(() => vi.clearAllMocks());

it("does not send a command on open or cancel", () => {
  const close = open();
  expect(screen.getByText(item.filename!)).toBeInTheDocument();
  expect(screen.getByText(/Moonraker · https:/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(close).toHaveBeenCalledOnce();
  expect(api.dispatchPrint).not.toHaveBeenCalled();
});

it("binds the confirmation to the displayed file and locks the button on failure", async () => {
  vi.mocked(api.dispatchPrint).mockRejectedValueOnce(new Error("Unconfirmed"));
  open();
  fireEvent.click(screen.getByLabelText("Upload and start print"));
  expect(screen.getByRole("button", { name: "Start print" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I checked that the bed is clear/));
  fireEvent.click(screen.getByRole("button", { name: "Start print" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Unconfirmed");
  expect(screen.getByRole("button", { name: "Start print" })).toBeDisabled();
  expect(api.dispatchPrint).toHaveBeenCalledOnce();
  expect(api.dispatchPrint).toHaveBeenCalledWith("one", {
    queueItemId: "job", version: item.dispatchVersion, sha256: item.dispatchSha256,
    printerVersion: "printer-version", confirmStart: true, bedReady: true,
  });
});

it("uploads a verified file without starting the printer", async () => {
  vi.mocked(api.dispatchPrint).mockResolvedValue({ uploaded: true });
  const close = open();
  fireEvent.click(screen.getByRole("button", { name: "Upload file" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(api.dispatchPrint).toHaveBeenCalledWith("one", {
    queueItemId: "job", version: item.dispatchVersion, sha256: item.dispatchSha256,
    printerVersion: "printer-version", confirmStart: false, confirmUpload: true,
  });
});

it("resolves the previous request without a new start", async () => {
  vi.mocked(api.resolveDispatch).mockResolvedValue({ id: item.id });
  vi.mocked(api.checkPrinter).mockResolvedValueOnce({ checkedAt: "2026-01-01T00:00:00.000Z",
    status: { state: "paused", filename: "enmesh-previous.gcode" }, history: [], version: "printer-version" });
  const close = open({ ...item, dispatchState: "unknown", dispatchPrinterName: "Workshop", dispatchPrinterId: "one" });
  expect(screen.getByRole("button", { name: "Print started" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  expect(await screen.findByText(/enmesh-previous.gcode/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Print started" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(api.resolveDispatch).toHaveBeenCalledWith("job", {
    version: item.dispatchVersion, outcome: "started", checkedAt: "2026-01-01T00:00:00.000Z",
  });
  expect(api.dispatchPrint).not.toHaveBeenCalled();
});
