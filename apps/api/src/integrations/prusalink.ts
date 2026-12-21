import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { readLan, writePrinter } from "./lan.js";
import type { PrinterAdapter, PrinterConnection } from "./printers.js";

// PrusaLink uses HTTP Digest on current firmware and X-Api-Key on older installations.
function digest(challenge: string, username: string, password: string, path: string, method = "GET") {
  if (!/^Digest /i.test(challenge)) return;
  const params = new Map<string, string>();
  for (const part of challenge.matchAll(/(\w+)\s*=\s*(?:"([^"\\\r\n]*)"|([\w-]+))/g)) {
    params.set(part[1]!.toLowerCase(), part[2] ?? part[3]!);
  }
  const realm = params.get("realm"), nonce = params.get("nonce"), opaque = params.get("opaque");
  const algorithm = (params.get("algorithm") ?? "MD5").toUpperCase();
  if (!realm || !nonce || !["MD5", "SHA-256"].includes(algorithm)) return;
  if (!params.get("qop")?.split(",").some(q => q.trim() === "auth")) return;
  const hash = (value: string) => createHash(algorithm).update(value).digest("hex");
  const cnonce = randomBytes(16).toString("hex");
  const user = hash(username + ":" + realm + ":" + password);
  const response = hash(user + ":" + nonce + ":00000001:" + cnonce + ":auth:" + hash(method + ":" + path));
  const fields = { username, realm, nonce, uri: path, response, cnonce, ...(opaque ? { opaque } : {}) };
  return "Digest " + Object.entries(fields).map(([k, v]) => k + '="' + v + '"').join(", ")
    + ", algorithm=" + algorithm + ", qop=auth, nc=00000001";
}

export async function prusaGet({ orgId, origin, username, apiKey }: PrinterConnection, path: string, signal: AbortSignal) {
  const reply = await readLan(orgId, origin, path, apiKey && !username ? { "X-Api-Key": apiKey } : {}, false, signal);
  if (reply.ok || !reply.challenge || !username || !apiKey) return reply;
  const authorization = digest(reply.challenge, username, apiKey, path);
  if (!authorization) return reply;
  return readLan(orgId, origin, path, { Authorization: authorization }, false, signal);
}

// Get a challenge with a safe read. Never replay an upload or start request.
export async function prusaWriteHeaders(
  { orgId, origin, username, apiKey }: PrinterConnection, method: "PUT" | "POST" | "DELETE", path: string, signal: AbortSignal,
): Promise<Record<string, string> | undefined> {
  if (!username) return apiKey ? { "X-Api-Key": apiKey } : {};
  const response = await readLan(orgId, origin, "/api/v1/status", {}, false, signal);
  if (response.ok || !response.challenge || !apiKey) return;
  const authorization = digest(response.challenge, username, apiKey, path, method);
  if (authorization) return { Authorization: authorization };
}

// PrusaLink addresses the current job by its native numeric ID. A lost reply
// leaves the outcome unknown. The caller must read the printer before retrying.
export async function controlPrusaJob(connection: PrinterConnection, action: "pause" | "resume" | "cancel",
  jobId: string, signal: AbortSignal): Promise<"acknowledged" | "rejected" | "unknown"> {
  if (!/^[1-9][0-9]{0,9}$/.test(jobId) || Number(jobId) > 2147483647 || signal.aborted) return "rejected";
  const path = "/api/v1/job/" + jobId + (action === "cancel" ? "" : "/" + action);
  const method = action === "cancel" ? "DELETE" : "PUT";
  const headers = await prusaWriteHeaders(connection, method, path, signal);
  if (!headers || signal.aborted) return "rejected";
  const response = await writePrinter(connection, method, path, headers, Buffer.alloc(0), signal);
  if (response?.code === 204) return "acknowledged";
  if (response && [401, 403, 404, 409].includes(response.code)) return "rejected";
  return "unknown";
}

const states = {
  IDLE: "idle", READY: "ready", BUSY: "busy", PRINTING: "printing", PAUSED: "paused",
  FINISHED: "complete", STOPPED: "cancelled", ERROR: "error", ATTENTION: "attention",
} as const;
const job = z.object({
  id: z.number().int().optional(),
  progress: z.number().min(0).max(100).nullish(),
  file: z.object({ name: z.string().optional(), display_name: z.string().optional() }).nullish(),
  time_remaining: z.number().finite().min(0).nullish(),
});
const statusSchema = z.object({
  printer: z.object({ state: z.string(), temp_nozzle: z.number().finite().nullish(),
    temp_bed: z.number().finite().nullish() }),
  job: job.nullish(),
});

export const prusalink: PrinterAdapter = {
  async status(connection) {
    const signal = AbortSignal.timeout(6000);
    const reply = await prusaGet(connection, "/api/v1/status", signal);
    if (!reply.ok) return { state: reply.state };
    const status = statusSchema.safeParse(reply.body);
    if (!status.success) return { state: "unavailable" };
    const raw = status.data.printer.state;
    if (!Object.hasOwn(states, raw)) return { state: "unavailable" };
    const state = states[raw as keyof typeof states];
    const bedReading = status.data.printer.temp_bed != null ? { bedC: status.data.printer.temp_bed } : {};
    if (state !== "printing" && state !== "paused") return { state, ...bedReading };
    const current = status.data.job;
    let details = current;
    if (!current?.file) {
      const response = await prusaGet(connection, "/api/v1/job", signal);
      const extra = response.ok && job.safeParse(response.body);
      if (extra && extra.success && (current?.id == null || extra.data.id === current.id)) details = extra.data;
    }
    const name = details?.file?.display_name || details?.file?.name;
    const filename = connection.apiKey && name?.includes(connection.apiKey) ? undefined : name?.split(/[\\/]/).pop()?.slice(0, 160);
    const percent = current?.progress ?? details?.progress;
    const remaining = current?.time_remaining ?? details?.time_remaining;
    return {
      state, filename, progress: percent == null ? undefined : percent / 100,
      ...(current?.id != null ? { jobId: String(current.id) } : {}),
      ...(remaining != null ? { remainingSeconds: remaining } : {}),
      ...(status.data.printer.temp_nozzle != null ? { nozzleC: status.data.printer.temp_nozzle } : {}),
      ...bedReading,
    };
  },
};
