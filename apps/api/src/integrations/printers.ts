import { z } from "zod";
import type { PrinterStatus } from "@enmesh/shared";
import { readLan } from "./lan.js";
import { prusalink } from "./prusalink.js";
import { moonrakerDispatch, prusaDispatch, type PrintDispatch } from "./dispatch.js";
import { bambu } from "./bambu.js";
export { allowedPrinterOrigins } from "./lan.js";

export interface PrinterConnection {
  orgId: string;
  origin: string;
  apiKey?: string;
  username?: string;
  serial?: string;
}

export interface PrinterAdapter {
  dispatch?: PrintDispatch;
  status(connection: PrinterConnection, forDispatch?: boolean): Promise<PrinterStatus>;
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

function parseStatus(body: unknown, forDispatch: boolean): PrinterStatus {
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) return { state: "unavailable" };
  const { print_stats: job, webhooks, virtual_sdcard: card } = parsed.data.result.status;
  if (forDispatch && (!job || webhooks?.state !== "ready")) return { state: "unavailable" };
  if (webhooks?.state === "startup") return { state: "starting" };
  if (webhooks && webhooks.state !== "ready") return { state: "error" };
  if (!job) return { state: webhooks ? "ready" : "unavailable" };
  if (job.state === "standby") return { state: "idle" };
  if (job.state !== "printing" && job.state !== "paused") return { state: job.state };
  const filename = job.filename?.split(/[\\/]/).pop()?.slice(0, 160);
  return { state: job.state, filename, progress: card?.progress };
}

const moonraker: PrinterAdapter = {
  dispatch: moonrakerDispatch,
  async status({ orgId, origin, apiKey }, forDispatch = false) {
    const reply = await readLan(orgId, origin, query, apiKey ? { "X-Api-Key": apiKey } : {});
    if (!reply.ok) return { state: reply.state };
    const reading = parseStatus(reply.body, forDispatch);
    if (apiKey && reading.filename?.includes(apiKey)) delete reading.filename;
    return reading;
  },
};

export const printerAdapters = { moonraker, prusalink: { ...prusalink, dispatch: prusaDispatch }, bambu };
