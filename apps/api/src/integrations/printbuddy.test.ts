import crypto from "node:crypto";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  PrintbuddyAmbiguousUploadError,
  PrintbuddyError,
  PrintbuddyPendingError,
  PrintbuddyRejectedError,
  handoffFileToPrintbuddy,
  validatePrintbuddyOrigin,
} from "./printbuddy.js";

const serversToClose: http.Server[] = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

async function startMockPrintbuddy(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void,
): Promise<string> {
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => handler(req, res, Buffer.concat(chunks)));
  });
  serversToClose.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("Unexpected mock address");
  return `http://127.0.0.1:${addr.port}`;
}

describe("Printbuddy push handoff client", () => {
  it("validates HTTPS or loopback origins and rejects paths or credentials", () => {
    expect(validatePrintbuddyOrigin("https://printbuddy.example/")).toBe("https://printbuddy.example");
    expect(validatePrintbuddyOrigin("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(validatePrintbuddyOrigin("http://localhost:3005")).toBe("http://localhost:3005");

    expect(() => validatePrintbuddyOrigin("http://printbuddy.example")).toThrow(
      PrintbuddyRejectedError,
    );
    expect(() => validatePrintbuddyOrigin("https://user:pass@printbuddy.example")).toThrow(
      PrintbuddyRejectedError,
    );
    expect(() => validatePrintbuddyOrigin("https://printbuddy.example/subpath")).toThrow(
      PrintbuddyRejectedError,
    );
  });

  it("uploads, verifies SHA-256 readback, and optionally queues gcode files", async () => {
    const gcodeBytes = Buffer.from("G28 ; home\nG1 X10 Y10 F3000\n", "utf8");
    const storedFiles = new Map<number, { filename: string; bytes: Buffer }>();
    const queuedIds: number[] = [];

    const baseUrl = await startMockPrintbuddy((req, res, body) => {
      if (req.headers["x-api-key"] !== "pb_secret_123") {
        res.writeHead(401).end();
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files/1/download")) {
        const stored = storedFiles.get(1);
        if (!stored) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(stored.bytes);
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files")) {
        const list = Array.from(storedFiles.entries()).map(([id, f]) => ({ id, filename: f.filename }));
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        expect(body.toString("utf8")).toContain('filename="plate.gcode"');
        storedFiles.set(1, { filename: "plate.gcode", bytes: gcodeBytes });
        res.writeHead(201, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: 1, filename: "plate.gcode" }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files/add-to-queue") {
        const parsed = JSON.parse(body.toString("utf8")) as { library_file_id: number };
        queuedIds.push(parsed.library_file_id);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await handoffFileToPrintbuddy({
      baseUrl,
      publicOrigin: "https://print.local:8443",
      apiKey: "pb_secret_123",
      filename: "plate.gcode",
      bytes: gcodeBytes,
      addToQueue: true,
    });

    expect(result.libraryFileId).toBe(1);
    expect(result.reconciled).toBe(false);
    expect(result.queued).toBe(true);
    expect(result.sha256).toBe(crypto.createHash("sha256").update(gcodeBytes).digest("hex"));
    expect(result.viewerUrl).toBe("https://print.local:8443/gcode-viewer?library_file=1");
    expect(queuedIds).toEqual([1]);

    // Reject queueing non-gcode mesh
    await expect(
      handoffFileToPrintbuddy({
        baseUrl,
        apiKey: "pb_secret_123",
        filename: "part.stl",
        bytes: Buffer.from("solid a\nendsolid a\n"),
        addToQueue: true,
      }),
    ).rejects.toThrow(PrintbuddyRejectedError);
  });

  it("rejects readback SHA-256 mismatch and HTTP redirects without forwarding keys", async () => {
    const mismatchUrl = await startMockPrintbuddy((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        res.writeHead(201, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: 7, filename: "part.stl" }),
        );
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/library/files/7/download") {
        res.writeHead(200).end(Buffer.from("corrupted bytes"));
        return;
      }
      res.writeHead(404).end();
    });

    await expect(
      handoffFileToPrintbuddy({
        baseUrl: mismatchUrl,
        apiKey: "pb_key",
        filename: "part.stl",
        bytes: Buffer.from("expected bytes"),
      }),
    ).rejects.toThrow(PrintbuddyError);

    const redirectUrl = await startMockPrintbuddy((_req, res) => {
      res.writeHead(302, { Location: "https://evil.example/steal" }).end();
    });

    await expect(
      handoffFileToPrintbuddy({
        baseUrl: redirectUrl,
        apiKey: "pb_key",
        filename: "part.stl",
        bytes: Buffer.from("expected bytes"),
      }),
    ).rejects.toThrow(/redirect/i);
  });

  it("reconciles cleanly after a 500 upload response and throws Pending when reconcileOnly finds nothing", async () => {
    const fileBytes = Buffer.from("G28\n", "utf8");
    let listCalls = 0;

    const flakyUrl = await startMockPrintbuddy((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        listCalls += 1;
        if (listCalls === 1) {
          res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
        } else {
          res.writeHead(200, { "Content-Type": "application/json" }).end(
            JSON.stringify([{ id: 42, filename: "retry.gcode" }]),
          );
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        // Simulates server saving the file but returning HTTP 500 before receipt
        res.writeHead(500).end();
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/library/files/42/download") {
        res.writeHead(200).end(fileBytes);
        return;
      }
      res.writeHead(404).end();
    });

    const reconciled = await handoffFileToPrintbuddy({
      baseUrl: flakyUrl,
      filename: "retry.gcode",
      bytes: fileBytes,
    });
    expect(reconciled.reconciled).toBe(true);
    expect(reconciled.libraryFileId).toBe(42);

    const emptyUrl = await startMockPrintbuddy((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
        return;
      }
      res.writeHead(404).end();
    });

    await expect(
      handoffFileToPrintbuddy({
        baseUrl: emptyUrl,
        filename: "missing.gcode",
        bytes: fileBytes,
        reconcileOnly: true,
      }),
    ).rejects.toThrow(PrintbuddyPendingError);
  });

  it("uploads a new revision when Printbuddy already holds different bytes under the same filename", async () => {
    const existingBytes = Buffer.from("solid old_part\nendsolid old_part\n", "utf8");
    const newBytes = Buffer.from("solid new_part_v2\nendsolid new_part_v2\n", "utf8");
    let postCount = 0;

    const url = await startMockPrintbuddy((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        const list = [{ id: 1, filename: "part.stl" }];
        if (postCount > 0) list.push({ id: 2, filename: "part.stl" });
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/library/files/1/download") {
        res.writeHead(200).end(existingBytes);
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/library/files/2/download") {
        res.writeHead(200).end(newBytes);
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        postCount += 1;
        res
          .writeHead(201, { "Content-Type": "application/json" })
          .end(JSON.stringify({ id: 2, filename: "part.stl" }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await handoffFileToPrintbuddy({
      baseUrl: url,
      filename: "part.stl",
      bytes: newBytes,
    });
    expect(postCount).toBe(1);
    expect(result.libraryFileId).toBe(2);
    expect(result.reconciled).toBe(false);

    // Ambiguous 500 with missing file raises PrintbuddyAmbiguousUploadError
    const brokenUrl = await startMockPrintbuddy((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(404).end();
    });
    await expect(
      handoffFileToPrintbuddy({
        baseUrl: brokenUrl,
        filename: "part.stl",
        bytes: newBytes,
      }),
    ).rejects.toThrow(PrintbuddyAmbiguousUploadError);
  });
});
