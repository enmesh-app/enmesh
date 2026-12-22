import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkshopJob, WorkshopPrinter } from "@enmesh/shared";
import { api, apiFetch, type QueueItemDto } from "../../lib/api.js";
import { PrinterJobReview } from "./PrinterJobReview.js";

vi.mock("../../lib/api.js", () => ({
  apiFetch: vi.fn(),
  api: { printerJobs: vi.fn(), reviewPrinterJob: vi.fn() },
}));
vi.mock("./WorkshopCamera.js", () => ({ WorkshopCamera: () => null }));

const printer = { id: "printer-1", name: "Voron", kind: "moonraker",
  profile: { nickname: "Voron B", nozzle: "0.6", firmware: "Klipper" } } as WorkshopPrinter;
const job = { id: "job-1", printerId: "printer-1", filename: "plate10.gcode",
  state: "uncertain", startedAt: "2026-12-20T10:00:00Z", lastSeenAt: "2026-12-20T10:01:00Z",
  endedAt: null, setup: { nozzle: "0.4", firmware: "Klipper" },
  queueId: null, reviewedAt: null, outcome: null } as WorkshopJob;
const queue = [{ id: "queue-1", status: "printing", quantity: 1, dispatchPrinterId: null,
  dispatchState: null, dispatchVersion: "version-1", filename: "plate10.gcode" }] as QueueItemDto[];

function show(canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onBuild = vi.fn();
  render(<QueryClientProvider client={client}><PrinterJobReview orgId="workshop" printer={printer}
    queue={queue} canWrite={canWrite} onClose={vi.fn()} onBuild={onBuild} /></QueryClientProvider>);
  return { client, onBuild };
}

describe("printer job review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.printerJobs).mockResolvedValue({ items: [job], hasMore: false });
    vi.mocked(api.reviewPrinterJob).mockResolvedValue({ id: job.id });
    vi.mocked(apiFetch).mockResolvedValue({ items: [] });
  });

  it("requires explicit confirmation and never chooses a queue item by filename", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Review result" }));
    expect(screen.getByText(/Matching names alone is not enough/)).toBeInTheDocument();
    expect(screen.getByText(/will not complete a build/)).toBeInTheDocument();
    expect(screen.getByText(/nozzle: 0.4 → 0.6/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save review" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Succeeded" }));
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));
    await waitFor(() => expect(api.reviewPrinterJob).toHaveBeenCalledWith("job-1", {
      outcome: "done", expectedLastSeenAt: job.lastSeenAt,
    }));
  });

  it("shows read-only history without recording actions for viewers", async () => {
    show(false);
    expect(await screen.findByText("plate10.gcode")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Review result" })).toBeNull();
    expect(api.reviewPrinterJob).not.toHaveBeenCalled();
  });

  it("keeps ambiguous and repeated filenames as separate observed jobs", async () => {
    vi.mocked(api.printerJobs).mockResolvedValue({ items: [job, { ...job, id: "job-2" }], hasMore: false });
    show();
    expect(await screen.findAllByText("plate10.gcode")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Review result" })).toHaveLength(2);
    expect(api.reviewPrinterJob).not.toHaveBeenCalled();
  });

  it("opens a linked job by its exact ID even when it is older than the history page", async () => {
    const linked = { ...job, id: "old-job", filename: "plate10.gcode" };
    vi.mocked(apiFetch).mockImplementation(async path => path === "/api/v1/workshop/printers/printer-1/jobs/old-job"
      ? linked as never : { items: [] } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><PrinterJobReview orgId="workshop" printer={printer}
      queue={queue} canWrite={false} focusJobId="old-job" onClose={vi.fn()} onBuild={vi.fn()} /></QueryClientProvider>);
    expect(await screen.findByText("Linked print")).toBeVisible();
    expect(await screen.findByText("plate10.gcode")).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith("/api/v1/workshop/printers/printer-1/jobs/old-job");
  });
});
