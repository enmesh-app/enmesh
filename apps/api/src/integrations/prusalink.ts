import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { readLan } from "./lan.js";
import type { PrinterAdapter, PrinterConnection } from "./printers.js";

// PrusaLink uses HTTP Digest on current firmware and X-Api-Key on older installations.
function digest(challenge: string, username: string, password: string, path: string) {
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
  const response = hash(user + ":" + nonce + ":00000001:" + cnonce + ":auth:" + hash("GET:" + path));
  const fields = { username, realm, nonce, uri: path, response, cnonce, ...(opaque ? { opaque } : {}) };
  return "Digest " + Object.entries(fields).map(([k, v]) => k + '="' + v + '"').join(", ")
    + ", algorithm=" + algorithm + ", qop=auth, nc=00000001";
}

async function get({ orgId, origin, username, apiKey }: PrinterConnection, path: string, signal: AbortSignal) {
  const reply = await readLan(orgId, origin, path, apiKey && !username ? { "X-Api-Key": apiKey } : {}, false, signal);
  if (reply.ok || !reply.challenge || !username || !apiKey) return reply;
  const authorization = digest(reply.challenge, username, apiKey, path);
  if (!authorization) return reply;
  return readLan(orgId, origin, path, { Authorization: authorization }, false, signal);
}

const states = {
  IDLE: "idle", READY: "ready", BUSY: "busy", PRINTING: "printing", PAUSED: "paused",
  FINISHED: "complete", STOPPED: "cancelled", ERROR: "error", ATTENTION: "attention",
} as const;
const job = z.object({
  id: z.number().int().optional(),
  progress: z.number().min(0).max(100).nullish(),
  file: z.object({ name: z.string().optional(), display_name: z.string().optional() }).nullish(),
});
const statusSchema = z.object({
  printer: z.object({ state: z.string() }),
  job: job.nullish(),
});

export const prusalink: PrinterAdapter = {
  async status(connection) {
    const signal = AbortSignal.timeout(6000);
    const reply = await get(connection, "/api/v1/status", signal);
    if (!reply.ok) return { state: reply.state };
    const status = statusSchema.safeParse(reply.body);
    if (!status.success) return { state: "unavailable" };
    const raw = status.data.printer.state;
    if (!Object.hasOwn(states, raw)) return { state: "unavailable" };
    const state = states[raw as keyof typeof states];
    if (state !== "printing" && state !== "paused") return { state };
    const current = status.data.job;
    let details = current;
    if (!current?.file) {
      const response = await get(connection, "/api/v1/job", signal);
      const extra = response.ok && job.safeParse(response.body);
      if (extra && extra.success && (current?.id == null || extra.data.id === current.id)) details = extra.data;
    }
    const name = details?.file?.display_name || details?.file?.name;
    const filename = connection.apiKey && name?.includes(connection.apiKey) ? undefined : name?.split(/[\\/]/).pop()?.slice(0, 160);
    const percent = current?.progress ?? details?.progress;
    return { state, filename, progress: percent == null ? undefined : percent / 100 };
  },
};
