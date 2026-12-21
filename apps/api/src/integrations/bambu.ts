import { randomBytes } from "node:crypto";
import tls from "node:tls";
import mqtt from "mqtt-packet";
import { z } from "zod";
import type { PrinterStatus } from "@enmesh/shared";
import type { PrinterAdapter } from "./printers.js";
import { approvedBambu } from "./lan.js";

const states = {
  IDLE: "idle", PREPARE: "starting", RUNNING: "printing", PAUSE: "paused",
  FINISH: "complete", FAILED: "error", SLICING: "busy", OFFLINE: "offline",
} as const;
const report = z.object({
  print: z.object({
    gcode_state: z.string(),
    mc_percent: z.number().min(0).max(100).nullish(),
    subtask_name: z.string().nullish(),
    gcode_file: z.string().nullish(),
    layer_num: z.number().int().min(0).nullish(),
    total_layer_num: z.number().int().min(0).nullish(),
    nozzle_temper: z.number().finite().nullish(),
    bed_temper: z.number().finite().nullish(),
    mc_remaining_time: z.number().finite().min(0).nullish(),
  }),
});

function readReport(payload: string, key: string): PrinterStatus | undefined {
  const parsed = report.safeParse(JSON.parse(payload));
  if (!parsed.success) return;
  const data = parsed.data.print;
  if (!Object.hasOwn(states, data.gcode_state)) return;
  const state = states[data.gcode_state as keyof typeof states];
  const bedReading = data.bed_temper != null ? { bedC: data.bed_temper } : {};
  if (state !== "printing" && state !== "paused") return { state, ...bedReading };
  const name = data.subtask_name || data.gcode_file;
  return {
    state,
    filename: name?.includes(key) ? undefined : name?.split(/[\\/]/).pop()?.slice(0, 160),
    progress: data.mc_percent == null ? undefined : data.mc_percent / 100,
    ...(data.layer_num != null ? { layer: data.layer_num } : {}),
    ...(data.total_layer_num != null ? { totalLayers: data.total_layer_num } : {}),
    ...(data.nozzle_temper != null ? { nozzleC: data.nozzle_temper } : {}),
    ...bedReading,
    ...(data.mc_remaining_time != null ? { remainingSeconds: data.mc_remaining_time * 60 } : {}),
  };
}

export const bambu: PrinterAdapter = {
  async status({ orgId, origin, apiKey, serial }) {
    const certificate = approvedBambu(orgId).get(origin);
    if (!certificate || !apiKey || !serial || !/^[a-zA-Z0-9]{6,32}$/.test(serial)) return { state: "blocked" };
    const topic = "device/" + serial;
    return new Promise<PrinterStatus>(resolve => {
      // The device certificate identifies this broker instead of a DNS name.
      // Validate the chain against that certificate and require an exact match.
      const socket = tls.connect({
        host: new URL(origin).hostname, port: 8883,
        ca: certificate.toString(), allowPartialTrustChain: true, rejectUnauthorized: true,
        checkServerIdentity: (_host, peer) => peer.fingerprint256 === certificate.fingerprint256
          ? undefined : new Error("Unexpected Bambu certificate."),
      });
      const timer = setTimeout(() => finish({ state: "offline" }), 7000);
      let stage: "tls" | "auth" | "subscribe" | "report" | "done" = "tls";
      function finish(status: PrinterStatus) {
        stage = "done";
        clearTimeout(timer);
        socket.destroy();
        resolve(status);
      }
      socket.once("error", () => finish({ state: socket.authorizationError ? "blocked" : "offline" }));
      socket.once("close", () => finish({ state: "offline" }));
      socket.once("secureConnect", () => {
        if (!socket.authorized) return finish({ state: "blocked" });
        stage = "auth";
        socket.write(mqtt.generate({
          cmd: "connect", protocolVersion: 4, clean: true, keepalive: 15,
          clientId: "enmesh-" + randomBytes(8).toString("hex"), username: "bblp", password: Buffer.from(apiKey),
        }));
      });
      const parser = mqtt.parser();
      parser.on("error", () => finish({ state: "unavailable" }));
      parser.on("packet", packet => {
        if (stage === "auth" && packet.cmd === "connack") {
          if (packet.returnCode !== 0) return finish({ state: "unauthorized" });
          stage = "subscribe";
          socket.write(mqtt.generate({
            cmd: "subscribe", messageId: 1, subscriptions: [{ topic: topic + "/report", qos: 0 }],
          }));
        } else if (stage === "subscribe" && packet.cmd === "suback" && packet.messageId === 1) {
          if (packet.granted[0] !== 0) return finish({ state: "unauthorized" });
          stage = "report";
          // Request a full snapshot. Subsequent unsolicited reports can be deltas.
          socket.write(mqtt.generate({
            cmd: "publish", topic: topic + "/request", qos: 0, retain: false, dup: false,
            payload: JSON.stringify({ pushing: { sequence_id: "0", command: "pushall" } }),
          }));
        } else if (stage === "report" && packet.cmd === "publish" && !packet.retain && packet.topic === topic + "/report") {
          const reading = readReport(packet.payload.toString(), apiKey);
          if (reading) finish(reading);
        }
      });
      let bytes = 0;
      socket.on("data", chunk => {
        if (!Buffer.isBuffer(chunk)) return finish({ state: "unavailable" });
        bytes += chunk.length;
        if (bytes > 256 * 1024) return finish({ state: "unavailable" });
        try { parser.parse(chunk); } catch { finish({ state: "unavailable" }); }
      });
    });
  },
};
