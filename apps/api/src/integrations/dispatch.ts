import { randomUUID } from "node:crypto";
import { z } from "zod";
import { writePrinter } from "./lan.js";
import { prusaGet, prusaWriteHeaders } from "./prusalink.js";
import type { PrinterConnection } from "./printers.js";

export type StartResult = "started" | "not_started" | "unknown";

export interface PrintDispatch {
  upload(connection: PrinterConnection, bytes: Buffer, sha256: string, signal: AbortSignal, attempt: string): Promise<string | undefined>;
  start(connection: PrinterConnection, name: string, signal: AbortSignal): Promise<StartResult>;
}

// Remote paths are generated here. Neither the catalog filename nor an upstream
// response can choose a start URL or overwrite a user-named job.
export function dispatchFilename(attempt: string) {
  // The server commits this UUID before upload, so recovery can identify the
  // exact transfer even after a restart or a lost start acknowledgment.
  return "enmesh-" + z.uuid().parse(attempt) + ".gcode";
}

function keyHeaders({ apiKey }: PrinterConnection): Record<string, string> {
  return apiKey ? { "X-Api-Key": apiKey } : {};
}

const uploaded = z.object({
  item: z.object({ path: z.string(), root: z.literal("gcodes"), size: z.number() }),
  print_started: z.literal(false), print_queued: z.literal(false),
});

export const moonrakerDispatch: PrintDispatch = {
  async upload(connection, bytes, sha256, signal, attempt) {
    const name = dispatchFilename(attempt);
    const boundary = "enmesh-" + randomUUID();
    const fields = { root: "gcodes", checksum: sha256, print: "false" };
    const prefix = Object.entries(fields).map(([field, value]) =>
      '--' + boundary + '\r\nContent-Disposition: form-data; name="' + field + '"\r\n\r\n' + value + '\r\n',
    ).join("") + '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' +
      name + '"\r\nContent-Type: application/octet-stream\r\n\r\n';
    const body = Buffer.concat([Buffer.from(prefix), bytes, Buffer.from("\r\n--" + boundary + "--\r\n")]);
    const response = await writePrinter(connection, "POST", "/server/files/upload", {
      ...keyHeaders(connection), "Content-Type": "multipart/form-data; boundary=" + boundary,
    }, body, signal);
    const result = uploaded.safeParse(response?.body);
    if (response?.code === 201 && result.success && result.data.item.path === name && result.data.item.size === bytes.length) {
      return name;
    }
  },
  async start(connection, name, signal) {
    const response = await writePrinter(connection, "POST", "/printer/print/start?filename=" + encodeURIComponent(name),
      keyHeaders(connection), Buffer.alloc(0), signal);
    return response?.code === 200 && z.object({ result: z.literal("ok") }).safeParse(response.body).success
      ? "started" : "unknown";
  },
};

const storage = z.object({
  storage_list: z.array(z.object({
    available: z.boolean(), read_only: z.boolean(), path: z.string(), free_space: z.number().optional(),
  })),
});

export const prusaDispatch: PrintDispatch = {
  async upload(connection, bytes, _sha256, signal, attempt) {
    const response = await prusaGet(connection, "/api/v1/storage", signal);
    if (!response.ok) return;
    const result = storage.safeParse(response.body);
    if (!result.success) return;
    // Buddy firmware reports "/usb/". The API examples omit the final slash.
    const targets = result.data.storage_list
      .map(s => ({ ...s, path: s.path.replace(/\/$/, "") }))
      .filter(s => s.available && !s.read_only && /^\/(usb|local)$/i.test(s.path));
    const target = targets[0];
    if (!target || targets.length !== 1 || (target.free_space != null && target.free_space < bytes.length)) return;
    const path = "/api/v1/files" + target.path + "/" + dispatchFilename(attempt);
    const headers = await prusaWriteHeaders(connection, "PUT", path, signal);
    if (!headers) return;
    const upload = await writePrinter(connection, "PUT", path, {
      ...headers, "Content-Type": "application/octet-stream", "Print-After-Upload": "?0", Overwrite: "?0",
    }, bytes, signal);
    if (upload?.code === 201) return path;
  },
  async start(connection, path, signal) {
    const headers = await prusaWriteHeaders(connection, "POST", path, signal);
    if (!headers) return "not_started";
    const response = await writePrinter(connection, "POST", path, headers, Buffer.alloc(0), signal);
    if (response?.code === 204) return "started";
    if (response && [401, 403, 404, 409].includes(response.code)) return "not_started";
    return "unknown";
  },
};
