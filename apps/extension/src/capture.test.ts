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

it("shows merchant evidence with Jev off and leaves rights and metadata alone", async () => {
  const request = vi.fn(async () => Response.json({ enabled: false }));
  vi.stubGlobal("fetch", request);
  await openCapture();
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
  await vi.waitFor(() => expect(status()).toContain("did not change any fields"));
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
