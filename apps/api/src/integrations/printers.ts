import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { z } from "zod";
import type { PrinterInput, PrinterStatus } from "@enmesh/shared";
import { config } from "../config.js";

export interface PrinterAdapter {
  status(connection: { orgId: string; origin: string; apiKey?: string }): Promise<PrinterStatus>;
}

const lan = new BlockList();
lan.addSubnet("10.0.0.0", 8);
lan.addSubnet("172.16.0.0", 12);
lan.addSubnet("192.168.0.0", 16);

function printerOrigin(value: string): string | undefined {
  if (value.length > 300 || !/^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?\/?$/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.port === "0") return;
    // Reject noncanonical IPv4 spellings. Only TLS endpoints can use DNS names.
    if (isIPv4(url.hostname)) {
      if (!lan.check(url.hostname) || value.split("/")[2]!.split(":")[0] !== url.hostname) return;
    } else if (url.protocol !== "https:" || url.hostname === "localhost" || !url.hostname.includes(".")) {
      return;
    }
    return url.origin;
  } catch {
    return;
  }
}

export function allowedPrinterOrigins(orgId: string): string[] {
  const origins = new Set<string>();
  for (const pair of config.printerOrigins.split(",")) {
    const entry = pair.trim();
    if (!entry.startsWith(orgId + "=")) continue;
    const origin = printerOrigin(entry.slice(orgId.length + 1));
    if (origin) origins.add(origin);
  }
  return [...origins];
}

const query = "/printer/objects/query?webhooks=state&print_stats=state,filename&virtual_sdcard=progress";
const responseSchema = z.object({
  result: z.object({
    status: z.object({
      webhooks: z.object({ state: z.enum(["ready", "startup", "shutdown", "error"]) }).optional(),
      print_stats: z.object({
        state: z.enum(["standby", "printing", "paused", "complete", "cancelled", "error"]),
        filename: z.string().max(1024).optional(),
      }).optional(),
      virtual_sdcard: z.object({ progress: z.number().min(0).max(1) }).optional(),
    }),
  }),
});

function parseStatus(bytes: Buffer): PrinterStatus {
  const parsed = responseSchema.safeParse(JSON.parse(bytes.toString("utf8")));
  if (!parsed.success) return { state: "unavailable" };
  const { print_stats: job, webhooks, virtual_sdcard: card } = parsed.data.result.status;
  if (webhooks?.state === "startup") return { state: "starting" };
  if (webhooks && webhooks.state !== "ready") return { state: "error" };
  if (!job) return { state: webhooks ? "ready" : "unavailable" };
  if (job.state === "standby") return { state: "idle" };
  if (job.state !== "printing" && job.state !== "paused") return { state: job.state };
  const filename = job.filename?.split(/[\\/]/).pop()?.slice(0, 160);
  return { state: job.state, filename, progress: card?.progress };
}

const moonraker: PrinterAdapter = {
  async status({ orgId, origin, apiKey }) {
    if (!allowedPrinterOrigins(orgId).includes(origin)) return { state: "blocked" };
    const target = new URL(query, origin);
    const transport = target.protocol === "https:" ? https : http;
    // Connect to the validated address from this lookup, without a second resolution.
    // The native client does not follow redirects. Do not pool authenticated sockets.
    return new Promise<PrinterStatus>((resolve) => {
      const request = transport.get(target, {
        agent: false,
        family: 4,
        signal: AbortSignal.timeout(5000),
        headers: apiKey ? { "X-Api-Key": apiKey } : {},
        lookup(host, _options, done) {
          lookup(host, { family: 4 }, (err, address) => {
            if (err) return done(err, "", 4);
            if (!isIPv4(address) || !lan.check(address)) {
              resolve({ state: "blocked" });
              return done(new Error("Address outside the printer network."), "", 4);
            }
            done(null, address, 4);
          });
        },
      }, async (response) => {
        const code = response.statusCode;
        if (code !== 200) {
          resolve({ state: code === 401 || code === 403 ? "unauthorized" : "unavailable" });
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        try {
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 64 * 1024) {
              resolve({ state: "unavailable" });
              return;
            }
            chunks.push(chunk);
          }
          const reading = parseStatus(Buffer.concat(chunks));
          if (apiKey && reading.filename?.includes(apiKey)) delete reading.filename;
          resolve(reading);
        } catch {
          resolve({ state: "unavailable" });
        }
      });
      request.on("error", () => resolve({ state: "offline" }));
    });
  },
};

export const printerAdapters: Record<PrinterInput["kind"], PrinterAdapter> = { moonraker };
