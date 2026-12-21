import { X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import tls from "node:tls";
import mqtt, { type Packet } from "mqtt-packet";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../config.js";
import { bambu } from "./bambu.js";

const original = config.bambuOrigins;
const origin = "mqtts://192.168.7.6:8883";
const trusted = new X509Certificate(tls.rootCertificates[0]!);
const connection = { origin, orgId: "workshop", serial: "ABC123", apiKey: "fixture-code" };

function broker(fingerprint256 = trusted.fingerprint256, returnCode = 0, textResponse = false,
  finalReport: Record<string, unknown> = { gcode_state: "PAUSE", mc_percent: 64, subtask_name: "arm",
    layer_num: 8, total_layer_num: 20, nozzle_temper: 211.5, bed_temper: 59, mc_remaining_time: 12 }) {
  config.bambuOrigins = "workshop=" + origin + "#" + trusted.raw.toString("base64");
  const sent: Packet[] = [];
  const parser = mqtt.parser();
  const socket = Object.assign(new EventEmitter(), {
    authorized: false, authorizationError: undefined as Error | undefined,
    destroy: vi.fn(),
    write: (data: Buffer) => parser.parse(data),
  });
  const send = (packet: Packet) => socket.emit("data", textResponse ? "unexpected text" : mqtt.generate(packet));
  parser.on("packet", packet => {
    sent.push(packet);
    queueMicrotask(() => {
      if (packet.cmd === "connect") send({ cmd: "connack", returnCode, sessionPresent: false });
      if (packet.cmd === "subscribe") send({ cmd: "suback", messageId: 1, granted: [0] });
      if (packet.cmd === "publish") {
        const report = { cmd: "publish", topic: "device/ABC123/report", qos: 0, retain: false, dup: false,
          payload: JSON.stringify({ print: { gcode_state: "IDLE" } }) } as const;
        send({ ...report, topic: "device/OTHER/report" });
        send({ ...report, retain: true });
        send({ ...report, payload: JSON.stringify({ print: finalReport }) });
      }
    });
  });
  vi.spyOn(tls, "connect").mockImplementation(((options: tls.ConnectionOptions) => {
    expect(options).toMatchObject({ ca: trusted.toString(), rejectUnauthorized: true, allowPartialTrustChain: true });
    socket.authorizationError = options.checkServerIdentity!("192.168.7.6", { fingerprint256 } as tls.PeerCertificate);
    socket.authorized = !socket.authorizationError;
    queueMicrotask(() => socket.authorizationError
      ? socket.emit("error", socket.authorizationError) : socket.emit("secureConnect"));
    return socket;
  }) as unknown as typeof tls.connect);
  return sent;
}

afterEach(() => {
  config.bambuOrigins = original;
  vi.restoreAllMocks();
});

describe("Bambu LAN", () => {
  it("keeps a valid idle bed reading and omits a missing one", async () => {
    broker(undefined, 0, false, { gcode_state: "IDLE", bed_temper: 34 });
    expect(await bambu.status(connection)).toEqual({ state: "idle", bedC: 34 });
    vi.restoreAllMocks();
    broker(undefined, 0, false, { gcode_state: "IDLE", bed_temper: null });
    expect(await bambu.status(connection)).toEqual({ state: "idle" });
  });
  it("blocks other workspaces and sends no credentials on certificate mismatch", async () => {
    const sent = broker("cd".repeat(32));
    expect(await bambu.status({ ...connection, orgId: "different" })).toEqual({ state: "blocked" });
    expect(tls.connect).not.toHaveBeenCalled();
    expect(await bambu.status(connection)).toEqual({ state: "blocked" });
    expect(sent).toEqual([]);
  });

  it("stops on text instead of passing decoded data to the binary MQTT parser", async () => {
    const sent = broker(undefined, 0, true);
    expect(await bambu.status(connection)).toEqual({ state: "unavailable" });
    expect(sent).toHaveLength(1);
  });

  it("stops after a rejected access code", async () => {
    const sent = broker(undefined, 5);
    expect(await bambu.status(connection)).toEqual({ state: "unauthorized" });
    expect(sent).toHaveLength(1);
  });

  it("requests only a status snapshot and ignores stale or unrelated reports", async () => {
    const sent = broker();
    expect(await bambu.status(connection)).toEqual({ state: "paused", filename: "arm", progress: 0.64,
      layer: 8, totalLayers: 20, nozzleC: 211.5, bedC: 59, remainingSeconds: 720 });
    expect(sent).toMatchObject([
      { cmd: "connect", username: "bblp", password: Buffer.from(connection.apiKey) },
      { cmd: "subscribe", qos: 1, subscriptions: [{ topic: "device/ABC123/report", qos: 0 }] },
      { cmd: "publish", topic: "device/ABC123/request",
        payload: Buffer.from(JSON.stringify({ pushing: { sequence_id: "0", command: "pushall" } })) },
    ]);
  });
});
