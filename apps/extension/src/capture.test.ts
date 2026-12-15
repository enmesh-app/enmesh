// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourcePage } from "./browser.js";

const captureId = "cc8c92dd-7d19-418b-9497-4c8883977958";
const source: SourcePage = {
  title: "Browser title",
  creator: "Site staff",
  candidates: {
    titles: [{ value: "Bench mount", source: "site_title" }],
    creators: [{ value: "Model designer", source: "site_creator" }],
  },
  merchantLabels: ["Merchant members can sell prints"],
};
const connection = { hub: "https://hub.example.test", key: "enm_fixture", workspaceId: "fixture", workspaceName: "Lab" };
const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
const status = () => document.querySelector("#suggestion-status")!.textContent;

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = readFileSync("popup.html", "utf8");
  window.location.hash = captureId;
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({ connections: [connection] }) },
      session: { get: async () => ({ [captureId]: source }), remove: async () => {} },
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

async function openCapture() {
  await import("./capture.js");
  await vi.waitFor(() => expect(input("model-name").value).toBe("Browser title"));
}

it("shows merchant evidence with suggestions off and leaves rights and metadata alone", async () => {
  const request = vi.fn(async () => Response.json({ enabled: false }));
  vi.stubGlobal("fetch", request);
  await openCapture();
  expect(document.getElementById("suggest-metadata")!.textContent).toBe("Suggest metadata");
  expect(request).not.toHaveBeenCalled();
  expect(document.getElementById("merchant-evidence")!.hidden).toBe(false);
  expect(document.getElementById("merchant-labels")!.textContent).toBe("Merchant members can sell prints");
  input("suggest-metadata").click();
  await vi.waitFor(() => expect(status()).toContain("disabled in Hub"));
  expect(input("model-name").value).toBe("Browser title");
  expect(input("rights").value).toBe("unverified");
});

it("preserves manual edits, applies supported untouched fields, and never sends tier labels", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ enabled: true, title: "Bench mount", creator: "Model designer" })));
  vi.stubGlobal("fetch", request);
  await openCapture();
  input("model-name").value = "My name";
  input("model-name").dispatchEvent(new Event("input"));
  input("suggest-metadata").click();
  await vi.waitFor(() => expect(input("creator").value).toBe("Model designer"));
  expect(input("model-name").value).toBe("My name");
  expect(input("rights").value).toBe("unverified");
  expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual(source.candidates);
});

it("keeps empty suggestions and provider failures distinct", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  vi.stubGlobal("fetch", request);
  await openCapture();
  input("suggest-metadata").click();
  await vi.waitFor(() => expect(status()).toContain("No fields changed"));
  input("suggest-metadata").click();
  await vi.waitFor(() => expect(status()).toContain("Suggestions are unavailable"));
  expect(input("model-name").value).toBe("Browser title");
  expect(input("creator").value).toBe("Site staff");
  expect(request).toHaveBeenCalledTimes(2);
});

it("sends only the reviewed guide section on a return visit without a file upload", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "saved" }));
  vi.stubGlobal("fetch", request);
  const guide = { section: "files", coverage: "partial", items: [], url: "https://www.printables.com/model/10-cap/files" };
  vi.stubGlobal("chrome", { storage: {
    local: { get: async () => ({ connections: [connection], ["guide|" + connection.hub + "|fixture|printables:10"]: captureId }),
      set: async () => {} },
    session: { get: async () => ({ [captureId]: { ...source, guide } }), remove: async () => {} },
  }});
  await openCapture();
  await vi.waitFor(() => expect(input("guide-target").value).toBe(captureId));
  expect(request).not.toHaveBeenCalled();
  input("save-guide").click();
  await vi.waitFor(() => expect(input("guide-status").textContent).toContain("Section saved"));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toBe(connection.hub + "/api/v1/storage/captures/source");
  expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ source: guide, modelSetId: captureId });
});

function mockPage(page: SourcePage, connections = [connection]) {
  vi.stubGlobal("chrome", {
    permissions: { request: vi.fn(async () => true) },
    storage: {
      local: { get: async () => ({ connections }), set: async () => {} },
      session: { get: async () => ({ [captureId]: page }), remove: async () => {} },
    },
  });
}

it("saves a single detected model in one action and keeps metadata editable", async () => {
  const file = "https://example.test/bracket.stl";
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("mesh"))
    .mockResolvedValueOnce(new Response(null, { headers: { Location: "/api/v1/storage/upload/abcdefghijklmnopqrstuvwx" } }))
    .mockResolvedValueOnce(new Response(null, { headers: { "Upload-Offset": "0" } }))
    .mockResolvedValueOnce(new Response(null, { headers: { "Upload-Offset": "4" } }))
    .mockResolvedValueOnce(Response.json({ modelSetId: captureId }));
  vi.stubGlobal("fetch", request);
  mockPage({ ...source, download: file, downloads: [file], licenses: ["CC-BY-4.0"] });
  await openCapture();
  expect(input("files").hidden).toBe(true);
  expect(input("connection").hidden).toBe(true);
  expect(input("model-license").textContent).toContain("CC-BY-4.0");
  expect(input("model-creator").textContent).toContain(source.creator);
  expect(request).not.toHaveBeenCalled();
  input("capture-button").click();
  await vi.waitFor(() => expect(input("capture-status").textContent).toContain("Model saved"));
  expect(request).toHaveBeenCalledTimes(5);
  expect(JSON.parse(String(request.mock.calls[4]?.[1]?.body))).toMatchObject({
    name: source.title, creatorName: source.creator, sourceUrl: file, usageRights: "unverified", licenseSpdx: "CC-BY-4.0",
  });
});

it("requires a choice for multiple files and never fetches a cover on open", async () => {
  const downloads = ["https://example.test/a.stl", "https://example.test/b.stl"];
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  mockPage({ ...source, cover: "https://cdn.example.test/photo.jpg", downloads, download: downloads[0] });
  await openCapture();
  expect(input("files").hidden).toBe(false);
  expect(input("download").value).toBe("");
  input("capture-button").click();
  expect(request).not.toHaveBeenCalled();
  input("file-choices").querySelectorAll("input")[1]!.click();
  expect(input("file-label").textContent).toContain("b.stl");
});

it("searches on request, ignores stale matches, and saves only to the chosen Model Set", async () => {
  const guide = { section: "files", coverage: "partial", items: [], url: "https://www.printables.com/model/10-cap/files" } as const;
  const first = { ...connection, canFindCaptureProjects: true };
  mockPage({ ...source, guide: { ...guide, items: [] } }, [first, { ...first, workspaceId: "second" }]);
  const results = { items: [{ name: "Cap", id: captureId }], more: false };
  let resolve!: (value: Response) => void;
  const request = vi.fn<typeof fetch>()
    .mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce(Response.json(results))
    .mockResolvedValueOnce(Response.json({ status: "saved" }));
  vi.stubGlobal("fetch", request);
  await openCapture();
  expect(request).not.toHaveBeenCalled();
  input("find-project").click();
  input("manage").click();
  input("workspace").value = connection.hub + "|second";
  input("workspace").dispatchEvent(new Event("change"));
  resolve(Response.json(results));
  await new Promise(done => setTimeout(done, 0));
  expect(input("matches").childElementCount).toBe(0);
  input("project-query").value = "Cap";
  input("find-project").click();
  await vi.waitFor(() => expect(input("matches").childElementCount).toBe(1));
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({ project: "printables:10", search: "Cap" });
  input("matches").querySelector("button")!.click();
  expect(input("selected-project").textContent).toContain("Cap");
  expect(request).toHaveBeenCalledTimes(2);
  input("save-guide").click();
  await vi.waitFor(() => expect(input("guide-status").textContent).toContain("Section saved"));
  expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({ source: guide, modelSetId: captureId });
  input("project-query").value = "Another project";
  input("project-query").dispatchEvent(new Event("input"));
  expect(input("guide-target").value).toBe("");
  input("save-guide").click();
  expect(request).toHaveBeenCalledTimes(3);
});

it("saves only checked links, then retries an expired download without repeating successful transfers", async () => {
  const downloads = ["a.stl", "b.stl", "leave.stl"].map(name => "https://files.example.test/" + name);
  const seen: string[] = [];
  const confirmations: Record<string, string>[] = [];
  let count = 0;
  const request = vi.fn<typeof fetch>(async (url, init) => {
    const href = String(url);
    if (new URL(href).origin === "https://files.example.test") {
      seen.push(href);
      if (href === downloads[1] && seen.length === 2) return new Response(null, { status: 403 });
      return new Response("mesh");
    }
    if (href.endsWith("/captures")) {
      confirmations.push(JSON.parse(String(init?.body)));
      return Response.json({ modelSetId: captureId });
    }
    if (init?.method === "POST") return new Response(null, { headers: {
      Location: "/api/v1/storage/upload/" + String(++count).padStart(24, "0"),
    } });
    return new Response(null, { headers: { "Upload-Offset": init?.method === "PATCH" ? "4" : "0" } });
  });
  vi.stubGlobal("fetch", request);
  mockPage({ ...source, url: "https://printables.com/model/175-test?signature=private", downloads });
  await openCapture();
  const checks = input("file-choices").querySelectorAll("input");
  checks[0]!.click();
  checks[1]!.click();
  expect(request).not.toHaveBeenCalled();
  expect(input("transfer-list").textContent).toContain("a.stl");
  input("capture-button").click();
  await vi.waitFor(() => expect(input("capture-button").textContent).toBe("Retry failed (1)"));
  expect(input("transfer-list").textContent).toContain("403");
  expect(input("transfer-list").textContent).toContain("Saved");
  input("capture-button").click();
  await vi.waitFor(() => expect(input("capture-button").textContent).toBe("Saved"));
  expect(seen).toEqual([downloads[0], downloads[1], downloads[1]]);
  expect(confirmations).toHaveLength(2);
  expect(confirmations[0]!.batchId).toBeTruthy();
  expect(confirmations[0]!.batchId).toBe(confirmations[1]!.batchId);
  expect(confirmations[0]!.sourceUrl).toBe("https://printables.com/model/175-test");
  expect(input("capture-button").disabled).toBe(true);
});
