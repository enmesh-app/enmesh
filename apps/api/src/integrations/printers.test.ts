import { createHash } from "node:crypto";
import { readSpools } from "./spoolman.js";
import http from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../config.js";
import { allowedPrinterOrigins, printerAdapters } from "./printers.js";
import { controlPrusaJob } from "./prusalink.js";

vi.mock("node:dns", () => ({
  lookup(_host: string, _options: unknown, done: (err: null, ip: string) => void) {
    done(null, "127.0.0.1");
  },
}));

const savedDispatch = config.dispatchOrigins;
const savedInventory = config.spoolmanOrigins;
const saved = config.printerOrigins;
const origin = "http://192.168.7.4:7125";
const orgId = "workshop";
const apiKey = "fake-fixture-key";
const read = () => printerAdapters.moonraker.status({ orgId, origin, apiKey });
let server: http.Server | undefined;

async function mockPrinter(handler: http.RequestListener) {
  config.printerOrigins = orgId + "=" + origin;
  server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test address");
  // Redirect only the test socket to a loopback fixture after validating the real target.
  const get = http.get;
  vi.spyOn(http, "get").mockImplementation((url, options, listener) => {
    const target = new URL(url.toString());
    expect(target.origin).toBe(origin);
    target.host = "127.0.0.1:" + address.port;
    return get(target, options, listener);
  });
  const request = http.request;
  vi.spyOn(http, "request").mockImplementation((url, options, listener) => {
    const target = new URL(url.toString());
    expect(target.origin).toBe(origin);
    target.host = "127.0.0.1:" + address.port;
    return request(target, options, listener);
  });
}

afterEach(async () => {
  config.dispatchOrigins = savedDispatch;
  config.spoolmanOrigins = savedInventory;
  config.printerOrigins = saved;
  vi.restoreAllMocks();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
  }
});

describe("OctoPrint read-only status", () => {
  it("uses the approved origin, key and bounded job fields without a fabricated job ID", async () => {
    let calls = 0;
    await mockPrinter((req, res) => {
      calls++;
      expect(req.method).toBe("GET");
      expect(req.url).toBe("/api/job");
      expect(req.headers["x-api-key"]).toBe(apiKey);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ state: "Printing", job: { file: { name: "plates/gear.gcode" } },
        progress: { completion: 25, printTimeLeft: 360 } }));
    });
    expect(await printerAdapters.octoprint.status({ orgId, origin, apiKey })).toEqual({
      state: "printing", filename: "gear.gcode", progress: 0.25, remainingSeconds: 360,
    });
    expect(calls).toBe(1);
  });

  it("reports denied access and malformed status without retries", async () => {
    let calls = 0;
    await mockPrinter((_req, res) => { calls++; res.writeHead(401).end(); });
    expect(await printerAdapters.octoprint.status({ orgId, origin, apiKey })).toEqual({ state: "unauthorized" });
    expect(calls).toBe(1);
  });

  it("blocks an unapproved origin without reaching the server", async () => {
    let calls = 0;
    await mockPrinter((_req, res) => { calls++; res.end("{}"); });
    config.printerOrigins = "";
    expect(await printerAdapters.octoprint.status({ orgId, origin, apiKey })).toEqual({ state: "blocked" });
    expect(calls).toBe(0);
  });
});

describe("PrusaLink job controls", () => {
  it("targets a native job ID, accepts one acknowledgement, and never repeats the action", async () => {
    const calls: string[] = [];
    await mockPrinter((req, res) => {
      calls.push(req.method + " " + req.url);
      if (req.method === "PUT" || req.method === "DELETE") {
        expect(req.headers["x-api-key"]).toBe(apiKey);
        res.writeHead(204).end();
      } else res.end("{}");
    });
    config.dispatchOrigins = config.printerOrigins;
    const connection = { orgId, origin, apiKey };
    for (const [action, path] of [["pause", "/api/v1/job/42/pause"],
      ["resume", "/api/v1/job/42/resume"], ["cancel", "/api/v1/job/42"]] as const) {
      expect(await controlPrusaJob(connection, action, "42", AbortSignal.timeout(2000))).toBe("acknowledged");
      expect(calls.at(-1)).toBe((action === "cancel" ? "DELETE" : "PUT") + " " + path);
    }
    expect(calls).toHaveLength(3);
    expect(await controlPrusaJob(connection, "pause", "../42", AbortSignal.timeout(2000))).toBe("rejected");
    expect(calls).toHaveLength(3);
  });

  it("leaves a lost acknowledgement unknown and rejects a known conflict", async () => {
    let calls = 0;
    await mockPrinter((_req, res) => { calls++; res.writeHead(calls === 1 ? 409 : 500).end(); });
    config.dispatchOrigins = config.printerOrigins;
    const connection = { orgId, origin, apiKey };
    expect(await controlPrusaJob(connection, "pause", "42", AbortSignal.timeout(2000))).toBe("rejected");
    expect(await controlPrusaJob(connection, "pause", "42", AbortSignal.timeout(2000))).toBe("unknown");
    expect(calls).toBe(2);
  });

  it("requires the separate write allowlist before sending a job command", async () => {
    let calls = 0;
    await mockPrinter((_req, res) => { calls++; res.writeHead(204).end(); });
    const result = await controlPrusaJob({ orgId, origin, apiKey }, "cancel", "42", AbortSignal.timeout(2000));
    expect(result).toBe("unknown");
    expect(calls).toBe(0);
  });
});

describe("Moonraker status", () => {
  it("requires an explicitly enabled, empty sensor for this workspace and printer", async () => {
    const workspace = crypto.randomUUID(), printerId = crypto.randomUUID();
    const sensor = "filament_switch_sensor tool0";
    const queries: string[] = [];
    let enabled = false;
    await mockPrinter((req, res) => {
      queries.push(req.url ?? "");
      res.end(JSON.stringify({ result: { status: { print_stats: { state: "paused" },
        [sensor]: { enabled, filament_detected: false } } } }));
    });
    config.printerOrigins = workspace + "=" + origin;
    vi.stubEnv("ENMESH_FILAMENT_SENSORS", JSON.stringify([{ orgId: workspace, printerId, sensor }]));
    try {
      const check = (id: string) => printerAdapters.moonraker.status({ orgId: workspace, printerId: id, origin });
      expect((await check(printerId)).runout).toBeUndefined();
      enabled = true;
      expect(await check(printerId)).toMatchObject({ state: "paused", runout: true });
      expect(queries[1]).toContain(encodeURIComponent(sensor) + "=enabled,filament_detected");
      expect((await check(crypto.randomUUID())).runout).toBeUndefined();
      expect(queries[2]).not.toContain("sensor");
    } finally { vi.unstubAllEnvs(); }
  });

  it("reads a bounded native job history without turning interruptions into successes", async () => {
    const calls: string[] = [];
    await mockPrinter((req, res) => {
      calls.push(req.url ?? "");
      res.end(JSON.stringify({ result: { jobs: [
        { job_id: "000003", filename: "plates/arm.gcode", status: "interrupted", start_time: 1700000030, end_time: null },
        { job_id: "000002", filename: "plates/arm.gcode", status: "completed", start_time: 1700000020, end_time: 1700000029 },
        { job_id: "000001", filename: "plates/arm.gcode", status: "in_progress", start_time: 1700000000, end_time: null },
      ] } }));
    });
    expect(await printerAdapters.moonraker.history!({ orgId, origin, apiKey })).toEqual([
      { jobId: "000003", filename: "arm.gcode", state: "interrupted", startedAt: "2023-11-14T22:13:50.000Z" },
      { jobId: "000002", filename: "arm.gcode", state: "complete", startedAt: "2023-11-14T22:13:40.000Z",
        endedAt: "2023-11-14T22:13:49.000Z" },
      { jobId: "000001", filename: "arm.gcode", state: "printing", startedAt: "2023-11-14T22:13:20.000Z" },
    ]);
    expect(calls).toEqual(["/server/history/list?limit=20&order=desc"]);
  });

  it("reports available layers and temperatures without inventing a job identity", async () => {
    await mockPrinter((_req, res) => res.end(JSON.stringify({ result: { status: {
      webhooks: { state: "ready" }, print_stats: { state: "printing", filename: "gear.gcode",
        info: { current_layer: 10, total_layer: 20 } },
      virtual_sdcard: { progress: 0.5 }, extruder: { temperature: 214.5 }, heater_bed: { temperature: 60 },
    } } })));
    expect(await read()).toEqual({ state: "printing", filename: "gear.gcode", progress: 0.5,
      layer: 10, totalLayers: 20, nozzleC: 214.5, bedC: 60 });
  });

  it("keeps valid bed readings through ready, idle and completed polling states", async () => {
    let state: "ready" | "standby" | "complete" = "ready";
    let temperature: number | null = 51;
    await mockPrinter((_req, res) => res.end(JSON.stringify({ result: { status: {
      webhooks: { state: "ready" },
      ...(state === "ready" ? {} : { print_stats: { state } }),
      heater_bed: { temperature },
    } } })));
    expect(await read()).toEqual({ state: "ready", bedC: 51 });
    state = "standby";
    temperature = 43;
    expect(await read()).toEqual({ state: "idle", bedC: 43 });
    state = "complete";
    temperature = 35;
    expect(await read()).toEqual({ state: "complete", bedC: 35 });
    temperature = null;
    expect(await read()).toEqual({ state: "complete" });
  });

  it("does not read unapproved history or accept malformed time data", async () => {
    config.printerOrigins = "";
    const get = vi.spyOn(http, "get");
    expect(await printerAdapters.moonraker.history!({ orgId, origin, apiKey })).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    get.mockRestore();
    await mockPrinter((_req, res) => res.end(JSON.stringify({ result: { jobs: [{
      job_id: "123", filename: "part.gcode", status: "completed", start_time: 999999999999999,
    }] } })));
    expect(await printerAdapters.moonraker.history!({ orgId, origin, apiKey })).toEqual([]);
  });

  it("limits each workspace to exact LAN origins and rechecks before connecting", async () => {
    const invalid = ["http://127.0.0.1", "http://[::1]", "https://169.254.169.254", "https://8.8.8.8",
      "http://3232235521", "http://printer.lan", origin + "/path", origin + "?query", origin + "#fragment",
      "https://user:pass@printer.lan", "ftp://printer.lan", "http://192.168.7.4:0"];
    config.printerOrigins = [...invalid, origin + "/", "https://printer.lan"].map(value => orgId + "=" + value).join(",");
    expect(allowedPrinterOrigins(orgId)).toEqual([origin, "https://printer.lan"]);
    expect(allowedPrinterOrigins("other")).toEqual([]);
    expect(await printerAdapters.moonraker.status({ orgId, origin: "https://printer.lan" })).toEqual({ state: "blocked" });
    const get = vi.spyOn(http, "get");
    config.printerOrigins = "";
    expect(await read()).toEqual({ state: "blocked" });
    expect(get).not.toHaveBeenCalled();
  });

  it("uses one GET for status and exposes only active job details", async () => {
    const requests: unknown[] = [];
    let state = "printing";
    await mockPrinter((req, res) => {
      requests.push([req.method, req.url, req.headers["x-api-key"]]);
      res.end(JSON.stringify({ result: { status: {
        webhooks: { state: "ready" }, print_stats: { state, filename: "parts/spacer.gcode", message: apiKey,
          info: { current_layer: null, total_layer: null } },
        heater_bed: { temperature: null },
        virtual_sdcard: { progress: 0.42 },
      } } }));
    });
    expect(await read()).toEqual({ state: "printing", filename: "spacer.gcode", progress: 0.42 });
    expect(requests).toEqual([["GET", "/printer/objects/query?webhooks=state&print_stats=state,filename,info&virtual_sdcard=progress&extruder=temperature&heater_bed=temperature", apiKey]]);
    state = "paused";
    expect(await read()).toEqual({ state, filename: "spacer.gcode", progress: 0.42 });
    state = "standby";
    expect(await read()).toEqual({ state: "idle" });
    state = "complete";
    expect(await read()).toEqual({ state });
  });

  it("refuses redirects, hides upstream errors, and bounds response bytes", async () => {
    let count = 0;
    await mockPrinter((_req, res) => {
      count++;
      if (count === 1) res.writeHead(302, { Location: origin + "/other" });
      if (count === 2) res.writeHead(401);
      if (count === 3) return res.end(" ".repeat(65536) + JSON.stringify({ result: { status: { webhooks: { state: "ready" } } } }));
      if (count === 4) return res.end(JSON.stringify({ result: { status: { virtual_sdcard: { progress: 2 } } } }));
      res.end(apiKey);
    });
    expect(await read()).toEqual({ state: "unavailable" });
    expect(count).toBe(1);
    expect(await read()).toEqual({ state: "unauthorized" });
    expect(await read()).toEqual({ state: "unavailable" });
    expect(await read()).toEqual({ state: "unavailable" });
    expect(await read()).toEqual({ state: "unavailable" });
  });

  it("stops waiting for a printer that never sends a response", async () => {
    await mockPrinter(() => {});
    const timeout = AbortSignal.timeout(50);
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout);
    expect(await read()).toEqual({ state: "offline" });
    expect(timer).toHaveBeenCalledWith(5000);
  });

  it("reports an interrupted connection without retrying", async () => {
    await mockPrinter(req => req.socket.destroy());
    expect(await read()).toEqual({ state: "offline" });
    expect(http.get).toHaveBeenCalledTimes(1);
  });
});

describe("PrusaLink status", () => {
  it("keeps bed readings while idle and after a print finishes", async () => {
    let state = "READY", bed: number | null = 54;
    await mockPrinter((_req, res) => res.end(JSON.stringify({ printer: { state, temp_bed: bed } })));
    const readStatus = () => printerAdapters.prusalink.status({ orgId, origin, apiKey });
    expect(await readStatus()).toEqual({ state: "ready", bedC: 54 });
    state = "FINISHED"; bed = 35;
    expect(await readStatus()).toEqual({ state: "complete", bedC: 35 });
    state = "IDLE"; bed = null;
    expect(await readStatus()).toEqual({ state: "idle" });
  });
  it("reads progress with an API key and ignores details from a different job", async () => {
    const calls: unknown[] = [];
    let jobId = 7;
    await mockPrinter((req, res) => {
      calls.push([req.method, req.url, req.headers["x-api-key"]]);
      res.end(JSON.stringify(req.url === "/api/v1/status"
        ? { printer: { state: "PRINTING" }, job: { id: 7, progress: 37.5 } }
        : { id: jobId, file: { display_name: "parts/bearing.gcode" } }));
    });
    const status = () => printerAdapters.prusalink.status({ orgId, origin, apiKey });
    expect(await status()).toEqual({ state: "printing", progress: 0.375, filename: "bearing.gcode", jobId: "7" });
    expect(calls).toEqual([["GET", "/api/v1/status", apiKey], ["GET", "/api/v1/job", apiKey]]);
    jobId++;
    expect(await status()).toEqual({ state: "printing", progress: 0.375, jobId: "7" });
  });

  it("answers a Digest challenge without sending the password as an API key", async () => {
    const calls: http.IncomingHttpHeaders[] = [];
    await mockPrinter((req, res) => {
      calls.push(req.headers);
      if (!req.headers.authorization) {
        return res.writeHead(401, { "WWW-Authenticate": 'Digest realm="Prusa", nonce="abc", qop="auth", algorithm=MD5' }).end();
      }
      res.end(JSON.stringify({ printer: { state: "READY" } }));
    });
    expect(await printerAdapters.prusalink.status({ orgId, origin, apiKey, username: "maker" })).toEqual({ state: "ready" });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain(apiKey);
    const auth = calls[1]!.authorization!;
    const cnonce = /cnonce="(\w+)"/.exec(auth)![1]!;
    const md5 = (s: string) => createHash("md5").update(s).digest("hex");
    // Fixed HA1 for the test user, realm and password in this Digest challenge.
    const expected = md5(["cb3441eb2affb3225e49a3520accc9ce", "abc", "00000001", cnonce, "auth", md5("GET:/api/v1/status")].join(":"));
    expect(auth).toContain('response="' + expected + '"');
  });
});

describe("FilaMan inventory", () => {
  it("reads only approved plugin pages without credentials and distinguishes zero from unknown", async () => {
    const calls: unknown[] = [];
    await mockPrinter((req, res) => {
      calls.push([req.method, req.url, req.headers["x-api-key"], req.headers.authorization]);
      res.setHeader("X-Total-Count", "3");
      res.end(JSON.stringify(req.url?.endsWith("offset=0") ? [
        { id: 1, filament: { material: "PLA" }, remaining_weight: 0 },
        { id: 2, filament: { material: "PETG" } },
      ] : [{ id: 3, filament: {}, archived: true }]));
    });
    const readInventory = () => readSpools({ orgId, origin, apiKey }, "filaman");
    expect(await readInventory()).toEqual({ error: "blocked" });
    config.spoolmanOrigins = orgId + "=" + origin;
    expect(await readInventory()).toEqual({ spools: [
      { id: 1, filament: { material: "PLA" }, remaining_weight: 0 },
      { id: 2, filament: { material: "PETG" } },
    ] });
    expect(calls).toEqual([0, 2].map(offset =>
      ["GET", "/spoolman/api/v1/spool?allow_archived=false&sort=id:asc&limit=100&offset=" + offset, undefined, undefined]));
  });

  it("rejects partial results, repeated IDs and a missing or changing total", async () => {
    let mode = "denied";
    await mockPrinter((req, res) => {
      if (mode === "denied") return res.writeHead(403).end();
      if (mode === "disabled") return res.writeHead(404).end();
      const second = req.url?.endsWith("offset=1");
      if (second && mode === "interrupted") return res.destroy();
      if (!second || mode !== "missing") res.setHeader("X-Total-Count", second && mode === "changed" ? "1" : "2");
      res.end(JSON.stringify(second && mode === "empty" ? [] : [
        { id: second && mode !== "duplicate" ? 2 : 1, filament: {} },
      ]));
    });
    config.spoolmanOrigins = orgId + "=" + origin;
    const readInventory = () => readSpools({ orgId, origin }, "filaman");
    expect(await readInventory()).toEqual({ error: "unauthorized" });
    mode = "disabled";
    expect(await readInventory()).toEqual({ error: "unavailable" });
    mode = "interrupted";
    expect(await readInventory()).toHaveProperty("error");
    for (mode of ["missing", "changed", "empty", "duplicate"]) {
      expect(await readInventory()).toEqual({ error: "incomplete" });
    }
  });
});

describe("Spoolman inventory", () => {
  it("requires separate approval and reads all pages before returning active spools", async () => {
    const calls: unknown[] = [];
    let mode = "ok";
    await mockPrinter((req, res) => {
      const next = req.url?.endsWith("offset=1");
      calls.push([req.method, req.url, req.headers["x-api-key"]]);
      if (next && mode === "fail") return res.writeHead(503).end();
      res.setHeader("X-Total-Count", "2");
      res.end(JSON.stringify([{ id: next && mode !== "duplicate" ? 2 : 1, archived: !!next, filament: {} }]));
    });
    const readInventory = () => readSpools({ orgId, origin, apiKey });
    expect(await readInventory()).toEqual({ error: "blocked" });
    config.spoolmanOrigins = orgId + "=" + origin;
    expect(await readInventory()).toEqual({ spools: [{ id: 1, archived: false, filament: {} }] });
    expect(calls).toEqual([0, 1].map(offset =>
      ["GET", "/api/v1/spool?allow_archived=false&sort=id:asc&limit=100&offset=" + offset, apiKey]));
    mode = "fail";
    expect(await readInventory()).toEqual({ error: "unavailable" });
    mode = "duplicate";
    expect(await readInventory()).toEqual({ error: "incomplete" });
  });
});

describe("opt-in printer writes", () => {
  const connection = { orgId, origin, apiKey };
  const bytes = Buffer.from("; synthetic job\n");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const signal = () => AbortSignal.timeout(3000);
  const attempt = "60cbb238-62bb-42da-b4fd-57348dfa067a";
  const moonraker = printerAdapters.moonraker.dispatch!;
  const prusa = printerAdapters.prusalink.dispatch;

  it("requires both workspace lists, uploads without auto-start, then starts the generated path once", async () => {
    const calls: string[] = [];
    let body = "";
    await mockPrinter(async (req, res) => {
      calls.push(req.method + " " + req.url);
      if (req.headers["x-api-key"] !== apiKey) return res.writeHead(401).end();
      if (req.url === "/server/files/upload") {
        for await (const chunk of req) body += chunk;
        const path = /filename="([^"]+)"/.exec(body)?.[1];
        return res.writeHead(201).end(JSON.stringify({
          item: { root: "gcodes", path, size: bytes.length }, print_started: false, print_queued: false,
        }));
      }
      res.end(JSON.stringify({ result: "ok" }));
    });
    config.dispatchOrigins = "other=" + origin;
    expect(await moonraker.upload(connection, bytes, checksum, signal(), attempt)).toBeUndefined();
    config.dispatchOrigins = config.printerOrigins;
    const remote = await moonraker.upload(connection, bytes, checksum, signal(), attempt);
    expect(remote).toBe("enmesh-" + attempt + ".gcode");
    expect(calls).toEqual(["POST /server/files/upload"]);
    expect(body).toContain('name="print"\r\n\r\nfalse');
    expect(body).toContain('name="checksum"\r\n\r\n' + checksum);
    expect(body).toContain(bytes.toString());
    expect(await moonraker.start(connection, remote!, signal())).toBe("started");
    config.printerOrigins = "";
    expect(await moonraker.start(connection, remote!, signal())).not.toBe("started");
    expect(calls).toEqual(["POST /server/files/upload", "POST /printer/print/start?filename=" + remote]);
  });

  it("rejects mismatched uploads, redirects and ambiguous start replies without retries", async () => {
    let calls = 0;
    await mockPrinter((req, res) => {
      calls++;
      if (calls === 1) return res.writeHead(201).end(JSON.stringify({
        item: { root: "gcodes", path: "different.gcode", size: bytes.length }, print_started: false, print_queued: false,
      }));
      if (calls === 2) return res.writeHead(307, { Location: origin + "/elsewhere" }).end();
      if (calls === 3) return res.end(JSON.stringify({ error: { message: apiKey } }));
      req.socket.destroy();
    });
    config.dispatchOrigins = config.printerOrigins;
    expect(await moonraker.upload(connection, bytes, checksum, signal(), attempt)).toBeUndefined();
    for (let i = 0; i < 3; i++) expect(await moonraker.start(connection, "job.gcode", signal())).toBe("unknown");
    expect(calls).toBe(4);
    expect(printerAdapters.bambu.dispatch).toBeUndefined();
  });

  it.each(["/usb/", "/usb", "/local/"])("uploads to Prusa volume %s without an overwrite and authenticates each method", async volume => {
    const calls: { method: string; path: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
    const user = { ...connection, username: "maker" };
    await mockPrinter(async (req, res) => {
      if (!req.headers.authorization) {
        return res.writeHead(401, { "WWW-Authenticate": 'Digest realm="Prusa", nonce="abc", qop="auth", algorithm=MD5' }).end();
      }
      if (req.url === "/api/v1/storage") return res.end(JSON.stringify({
        storage_list: [{ path: volume, name: volume.split("/")[1], type: volume.startsWith("/usb") ? "USB" : "LOCAL",
          available: true, read_only: false }],
      }));
      let body = "";
      for await (const chunk of req) body += chunk;
      calls.push({ method: req.method!, path: req.url!, headers: req.headers, body });
      res.writeHead(req.method === "PUT" ? 201 : 204).end();
    });
    config.dispatchOrigins = config.printerOrigins;
    const path = await prusa.upload(user, bytes, checksum, signal(), attempt);
    expect(path).toContain("/enmesh-" + attempt + ".gcode");
    expect(path).toMatch(/^\/api\/v1\/files\/(usb|local)\/enmesh-[\da-f-]+\.gcode$/);
    expect(path?.split("/")[4]).toBe(volume.split("/")[1]);
    expect(await prusa.start(user, path!, signal())).toBe("started");
    expect(calls).toMatchObject([
      { method: "PUT", path, headers: { overwrite: "?0", "print-after-upload": "?0" }, body: bytes.toString() },
      { method: "POST", path, body: "" },
    ]);
    expect(JSON.stringify(calls)).not.toContain(apiKey);
    for (const call of calls) {
      const auth = call.headers.authorization!;
      const cnonce = /cnonce="(\w+)"/.exec(auth)![1]!;
      const md5 = (s: string) => createHash("md5").update(s).digest("hex");
      const expected = md5(["cb3441eb2affb3225e49a3520accc9ce", "abc", "00000001", cnonce, "auth", md5(call.method + ":" + path)].join(":"));
      expect(auth).toContain('response="' + expected + '"');
    }
  });
});
