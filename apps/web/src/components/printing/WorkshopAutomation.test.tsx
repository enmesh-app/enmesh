import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/api.js";
import { WorkshopTransfer } from "./WorkshopTransfer.js";
import { WorkshopRules } from "./WorkshopRules.js";

vi.mock("../../lib/api.js", () => ({ apiFetch: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
const wrap = (element: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        })
      }
    >
      {element}
    </QueryClientProvider>,
  );
const archive = {
  format: "enmesh-workshop",
  version: 1,
  source: "00000000-0000-4000-8000-000000000001",
  files: [],
  profiles: [],
  spools: [],
  queue: [],
  runs: [],
  history: [],
};

it("names unsupported archive fields before an import request", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ items: [] } as never);
  wrap(<WorkshopTransfer orgId="shop" canManage />);
  const file = new File([JSON.stringify({ ...archive, apiKey: "private-example" })], "workshop.json",
    { type: "application/json" });
  await userEvent.upload(screen.getByLabelText("Enmesh workshop JSON"), file);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unsupported fields: apiKey");
  expect(screen.queryByText("private-example")).toBeNull();
  expect(screen.getByRole("button", { name: "Preview import" })).toBeDisabled();
});

it("previews each import decision and applies only after review", async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith("/templates") || path.endsWith("/history")) return { items: [] } as never;
    if (path.endsWith("/preview"))
      return {
        previewId: "review-1",
        items: [
          { kind: "file", sourceId: "gear", status: "ready" },
          { kind: "queue", sourceId: "old", status: "blocked", reason: "File missing" },
        ],
        counts: { ready: 1, already: 0, blocked: 1 },
      } as never;
    return { added: 1, skipped: 0, blocked: 1 } as never;
  });
  wrap(<WorkshopTransfer orgId="shop" canManage />);
  const file = new File([JSON.stringify(archive)], "workshop.json", { type: "application/json" });
  await userEvent.upload(screen.getByLabelText("Enmesh workshop JSON"), file);
  await userEvent.click(screen.getByRole("button", { name: "Preview import" }));
  expect(await screen.findByText("File missing", { exact: false })).toBeVisible();
  expect(screen.getByText(/0 ready to add · 1 local file matched/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Import ready records" })).toBeDisabled();
});

it("previews profiles with the same ID from different workshops by their original names", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  const source = "00000000-0000-4000-8000-000000000003";
  const profiles = [{ id, workshop: {}, name: "Desk printer" }, { id, source, workshop: {}, name: "Shed printer" }];
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (!path.endsWith("/preview")) return { items: [] } as never;
    return {
      previewId: "recovery",
      items: profiles.map((p) => ({ kind: "profile", sourceId: p.id, source: p.source, status: "ready" })),
      counts: { ready: 2, already: 0, blocked: 0 },
    } as never;
  });
  wrap(<WorkshopTransfer orgId="shop" canManage />);
  const file = new File([JSON.stringify({ ...archive, profiles })], "workshop.json", { type: "application/json" });
  await userEvent.upload(screen.getByLabelText("Enmesh workshop JSON"), file);
  await userEvent.click(screen.getByRole("button", { name: "Preview import" }));
  expect(await screen.findByText("Desk printer")).toBeVisible();
  expect(screen.getByText("Shed printer")).toBeVisible();
});

it("applies reviewed records and shows the saved result", async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith("/templates"))
      return {
        items: [
          {
            source: "shop",
            sourceId: "p1",
            name: "Core",
            workshop: { nozzle: "0.4 mm" },
            createdAt: "2026-12-21T00:00:00Z",
          },
        ],
      } as never;
    if (path.endsWith("/history")) return { items: [] } as never;
    if (path.endsWith("/preview"))
      return {
        previewId: "review-1",
        items: [{ kind: "profile", sourceId: "p1", status: "ready", reason: "Save as template." }],
        counts: { ready: 1, already: 0, blocked: 0 },
      } as never;
    return { added: 1, skipped: 0, blocked: 0 } as never;
  });
  wrap(<WorkshopTransfer orgId="shop" canManage />);
  await userEvent.click(await screen.findByText("Core"));
  expect(screen.getByText("0.4 mm")).toBeVisible();
  const file = new File(
    [
      JSON.stringify({
        ...archive,
        profiles: [{ id: "00000000-0000-4000-8000-000000000002", name: "Core", workshop: {} }],
      }),
    ],
    "workshop.json",
    { type: "application/json" },
  );
  await userEvent.upload(screen.getByLabelText("Enmesh workshop JSON"), file);
  await userEvent.click(screen.getByRole("button", { name: "Preview import" }));
  expect(await screen.findByText(/1 ready to add/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Import ready records" }));
  await waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/v1/workshop-transfer/apply",
      expect.objectContaining({ body: expect.stringContaining('"previewId":"review-1"') }),
    ),
  );
  expect(await screen.findByText("1 added", { exact: false })).toBeVisible();
});

it("shows group exclusions and one switch for all rules", async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === "/api/v1/workshop-rules")
      return {
        enabled: false,
        rules: [{ id: "r1", name: "Cool bed", kind: "bed-cooled", group: "Core", threshold: 35, enabled: true }],
        results: [],
      } as never;
    if (path.endsWith("/preview"))
      return {
        affected: [{ id: "p1", name: "Core One" }],
        excluded: [{ id: "p2", name: "Stored backup", reason: "stored" }],
      } as never;
    return {} as never;
  });
  wrap(<WorkshopRules orgId="shop" canManage groups={["Core"]} />);
  expect(await screen.findByText("Cool bed")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Test rule" }));
  expect(await screen.findByText("Stored backup", { exact: false })).toBeVisible();
  expect(screen.getByText("Core One")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Turn on rules" }));
  await waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/v1/workshop-rules/settings",
      expect.objectContaining({ body: '{"enabled":true}' }),
    ),
  );
});
