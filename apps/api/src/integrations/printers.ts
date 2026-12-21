import { z } from "zod";
import type { PrinterHistoryEntry, PrinterStatus } from "@enmesh/shared";
import { readLan } from "./lan.js";
import { prusalink } from "./prusalink.js";
import { moonrakerDispatch, prusaDispatch, type PrintDispatch } from "./dispatch.js";
import { bambu } from "./bambu.js";
import { octoprint } from "./octoprint.js";
export { allowedPrinterOrigins } from "./lan.js";

export interface PrinterConnection {
  orgId: string;
  printerId?: string;
  origin: string;
  apiKey?: string;
  username?: string;
  serial?: string;
}

export interface PrinterAdapter {
  dispatch?: PrintDispatch;
  status(connection: PrinterConnection, forDispatch?: boolean): Promise<PrinterStatus>;
  history?(connection: PrinterConnection): Promise<PrinterHistoryEntry[]>;
}

const query = "/printer/objects/query?webhooks=state&print_stats=state,filename,info&virtual_sdcard=progress&extruder=temperature&heater_bed=temperature";
const finite = z.number().finite();
const sensorList = z.array(z.object({
  orgId: z.uuid(), printerId: z.uuid(), sensor: z.string().regex(/^filament_(switch|motion)_sensor [a-zA-Z0-9_-]{1,64}$/),
}));
function sensorName(orgId: string, printerId?: string) {
  if (!printerId || !process.env.ENMESH_FILAMENT_SENSORS) return;
  try {
    return sensorList.parse(JSON.parse(process.env.ENMESH_FILAMENT_SENSORS))
      .find(item => item.orgId === orgId && item.printerId === printerId)?.sensor;
  } catch { return; }
}
const emptySensor = z.object({ enabled: z.literal(true), filament_detected: z.literal(false) });
const responseSchema = z.object({
  result: z.object({
    status: z.object({
      webhooks: z.object({ state: z.enum(["ready", "startup", "shutdown", "error"]) }).optional(),
      print_stats: z.object({
        state: z.enum(["standby", "printing", "paused", "complete", "cancelled", "error"]),
        filename: z.string().max(1024).optional(),
        info: z.object({ current_layer: finite.int().min(0).nullish(), total_layer: finite.int().min(0).nullish() }).nullish(),
      }).optional(),
      virtual_sdcard: z.object({ progress: z.number().min(0).max(1) }).optional(),
      extruder: z.object({ temperature: finite.nullish() }).nullish(),
      heater_bed: z.object({ temperature: finite.nullish() }).nullish(),
    }),
  }),
});

function parseStatus(body: unknown, forDispatch: boolean): PrinterStatus {
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) return { state: "unavailable" };
  const { print_stats: job, webhooks, virtual_sdcard: card, extruder, heater_bed: bed } = parsed.data.result.status;
  if (forDispatch && (!job || webhooks?.state !== "ready")) return { state: "unavailable" };
  if (webhooks?.state === "startup") return { state: "starting" };
  if (webhooks && webhooks.state !== "ready") return { state: "error" };
  const bedReading = bed?.temperature != null ? { bedC: bed.temperature } : {};
  if (!job) return webhooks ? { state: "ready", ...bedReading } : { state: "unavailable" };
  if (job.state === "standby") return { state: "idle", ...bedReading };
  if (job.state !== "printing" && job.state !== "paused") return { state: job.state, ...bedReading };
  const filename = job.filename?.split(/[\\/]/).pop()?.slice(0, 160);
  return {
    state: job.state, filename, progress: card?.progress,
    ...(job.info?.current_layer != null ? { layer: job.info.current_layer } : {}),
    ...(job.info?.total_layer != null ? { totalLayers: job.info.total_layer } : {}),
    ...(extruder?.temperature != null ? { nozzleC: extruder.temperature } : {}),
    ...bedReading,
  };
}

const historySchema = z.object({ result: z.object({ jobs: z.array(z.object({
  job_id: z.string().min(1).max(128),
  filename: z.string().min(1).max(1024),
  status: z.enum(["in_progress", "completed", "cancelled", "error", "klippy_shutdown", "klippy_disconnect", "interrupted"]),
  start_time: finite.nonnegative().max(8_640_000_000),
  end_time: finite.nonnegative().max(8_640_000_000).nullish(),
})).max(20) }) });

const historyState = {
  in_progress: "printing", completed: "complete", cancelled: "cancelled", error: "error",
  klippy_shutdown: "interrupted", klippy_disconnect: "interrupted", interrupted: "interrupted",
} as const;

const moonraker: PrinterAdapter = {
  dispatch: moonrakerDispatch,
  async status({ orgId, origin, apiKey, printerId }, forDispatch = false) {
    const sensor = !forDispatch && sensorName(orgId, printerId);
    const path = sensor ? query + "&" + encodeURIComponent(sensor) + "=enabled,filament_detected" : query;
    const reply = await readLan(orgId, origin, path, apiKey ? { "X-Api-Key": apiKey } : {});
    if (!reply.ok) return { state: reply.state };
    const reading = parseStatus(reply.body, forDispatch);
    if (sensor && (reading.state === "printing" || reading.state === "paused")) {
      const schema = z.object({ result: z.object({ status: z.object({ [sensor]: emptySensor }) }) });
      if (schema.safeParse(reply.body).success) reading.runout = true;
    }
    if (apiKey && reading.filename?.includes(apiKey)) delete reading.filename;
    return reading;
  },
  async history({ orgId, origin, apiKey }) {
    const reply = await readLan(orgId, origin, "/server/history/list?limit=20&order=desc",
      apiKey ? { "X-Api-Key": apiKey } : {});
    if (!reply.ok) return [];
    const parsed = historySchema.safeParse(reply.body);
    if (!parsed.success) return [];
    return parsed.data.result.jobs.filter(job => !apiKey || !job.filename.includes(apiKey)).map(job => ({
      jobId: job.job_id,
      filename: job.filename.split(/[\\/]/).pop()!.slice(0, 160),
      state: historyState[job.status],
      startedAt: new Date(job.start_time * 1000).toISOString(),
      ...(job.end_time != null ? { endedAt: new Date(job.end_time * 1000).toISOString() } : {}),
    }));
  },
};

export const printerAdapters = { moonraker, prusalink: { ...prusalink, dispatch: prusaDispatch }, bambu, octoprint };
