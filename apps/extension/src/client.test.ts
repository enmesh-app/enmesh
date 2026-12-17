import { afterEach, expect, it, vi } from "vitest";
import { createUpload, downloadFile, pair, suggestCaptureMetadata, uploadChunks, type Connection } from "./client.js";

const connection: Connection = {
  hub: "http://127.0.0.1:3000",
  key: "enm_capture",
  workspaceId: "workspace",
  workspaceName: "Workshop",
};
const uploadPath = "/api/v1/storage/upload/abcdefghijklmnopqrstuvwx";

afterEach(() => vi.unstubAllGlobals());

it("retries with plain candidates when an older Hub rejects source details", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ enabled: true, title: "Bracket" }));
  vi.stubGlobal("fetch", fetcher);
  const candidates = { titles: [{ value: "Bracket", source: "site_title" as const }], creators: [] };
  await expect(suggestCaptureMetadata(connection, candidates)).resolves.toEqual({ enabled: true, title: "Bracket" });
  const payloads = fetcher.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
  expect(payloads).toEqual([candidates, { titles: ["Bracket"], creators: [], merchantLabels: [] }]);
});

it("pairs only with a Capture key in the key's workspace", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        activeOrgId: "workspace",
        canCapture: true,
        organizations: [{ id: "workspace", name: "Workshop" }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        activeOrgId: "workspace",
        canCapture: false,
        organizations: [{ id: "workspace", name: "Workshop" }],
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  await expect(pair(connection.hub, connection.key)).resolves.toEqual(connection);
  await expect(pair(connection.hub, connection.key)).rejects.toThrow("Create a Capture API key");
  const init = fetcher.mock.calls[0]![1] as RequestInit;
  expect(new Headers(init.headers).get("X-API-Key")).toBe(connection.key);
  expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
});

it("rejects a server-provided upload URL outside the paired Hub route", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(null, {
        status: 201,
        headers: { Location: "https://other.example/upload" },
      }),
    ),
  );
  await expect(createUpload(connection, new File(["mesh"], "model.stl"))).rejects.toThrow(
    "invalid upload location",
  );
});

it("recovers the server offset after an upload response is lost", async () => {
  const size = 2 * 1024 * 1024 + 1;
  const progress = vi.fn();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { headers: { "Upload-Offset": "0" } }))
    .mockRejectedValueOnce(new TypeError("Network error"))
    .mockResolvedValueOnce(new Response(null, { headers: { "Upload-Offset": String(size - 1) } }))
    .mockResolvedValueOnce(
      new Response(null, { status: 204, headers: { "Upload-Offset": String(size) } }),
    );
  vi.stubGlobal("fetch", fetcher);
  await uploadChunks(
    connection,
    { path: uploadPath, file: new File([new Uint8Array(size)], "model.stl") },
    progress,
  );
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(["HEAD", "PATCH", "HEAD", "PATCH"]);
  expect(new Headers(fetcher.mock.calls[3]![1].headers).get("Upload-Offset")).toBe(String(size - 1));
  expect(progress.mock.calls.flat()).toEqual([0, size - 1, size]);
});

it("uses browser credentials for downloads without sending the Hub API key", async () => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response("mesh", {
      headers: { "Content-Disposition": 'attachment; filename="download.stl"' },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const url = new URL("https://creator.example/signed-download");
  const file = await downloadFile(url, 64);
  expect(file.name).toBe("download.stl");
  expect(await file.text()).toBe("mesh");
  expect(fetcher).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ credentials: "include", cache: "no-store" }),
  );
});

it("rejects a split sign-in form and an expired attachment without revealing the link", async () => {
  const url = new URL("https://www.patreon.com/file?h=private");
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of ["\uFEFF <!-- Please log in --> <ht", "ml><form>Login</form></html>"]) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": "application/octet-stream" } }))
    .mockResolvedValueOnce(new Response("", { status: 410 })));
  await expect(downloadFile(url, 1024, "post.zip")).rejects.toThrow("returned a web page");
  await expect(downloadFile(url, 1024, "post.zip")).rejects.toThrow(/^The site denied access \(HTTP 410\)\. Sign in again or select a local file\. Earlier saves are safe\.$/);
});

it("stops an oversized download without creating an upload and rejects an expired login page", async () => {
  const url = new URL("https://files.example.test/model.stl");
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("beyond limit"))
    .mockResolvedValueOnce(new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } }));
  vi.stubGlobal("fetch", fetcher);
  await expect(downloadFile(url, 4)).rejects.toThrow("exceeds");
  await expect(downloadFile(url, 64)).rejects.toThrow("Sign in to the source site");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
