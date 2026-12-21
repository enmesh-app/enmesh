import { X509Certificate } from "node:crypto";
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIPv4, type LookupFunction } from "node:net";
import { config } from "../config.js";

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

export function allowedPrinterOrigins(orgId: string, inventory = false): string[] {
  return approvedOrigins(orgId, inventory ? config.spoolmanOrigins : config.printerOrigins);
}

function approvedOrigins(orgId: string, list: string): string[] {
  const origins = new Set<string>();
  for (const pair of list.split(",")) {
    const entry = pair.trim();
    if (!entry.startsWith(orgId + "=")) continue;
    const origin = printerOrigin(entry.slice(orgId.length + 1));
    if (origin) origins.add(origin);
  }
  return [...origins];
}

// Trust only the certificate selected by the operator for this workspace and broker.
export function approvedBambu(orgId: string) {
  const approved = new Map<string, X509Certificate>();
  for (const pair of config.bambuOrigins.split(",")) {
    const entry = pair.trim();
    if (!entry.startsWith(orgId + "=")) continue;
    const spec = entry.slice(orgId.length + 1);
    const match = /^(mqtts:\/\/([0-9.]+):8883)#([A-Za-z0-9+/]{1,16384}={0,2})$/.exec(spec);
    if (!match || !isIPv4(match[2]!) || !lan.check(match[2]!)) continue;
    try {
      const certificate = new X509Certificate(Buffer.from(match[3]!, "base64"));
      if (certificate.raw.toString("base64") === match[3]) approved.set(match[1]!, certificate);
    } catch {
      // Ignore malformed entries. Never fall back to an unverified connection.
    }
  }
  return approved;
}

export function dispatchAllowed(orgId: string, origin: string) {
  return allowedPrinterOrigins(orgId).includes(origin) && approvedOrigins(orgId, config.dispatchOrigins).includes(origin);
}

function privateLookup(blocked: () => void): LookupFunction {
  return (host, _options, done) => {
    lookup(host, { family: 4 }, (err, address) => {
      if (err) return done(err, "", 4);
      if (!isIPv4(address) || !lan.check(address)) {
        blocked();
        return done(new Error("Address outside the printer network."), "", 4);
      }
      done(null, address, 4);
    });
  };
}

type Reply =
  | { ok: true; body: unknown; total?: string }
  | { ok: false; state: "blocked" | "unauthorized" | "unavailable" | "offline"; challenge?: string };

export async function readLan(
  orgId: string, origin: string, path: string, headers: Record<string, string>,
  inventory = false, signal = AbortSignal.timeout(5000),
): Promise<Reply> {
  if (!allowedPrinterOrigins(orgId, inventory).includes(origin)) return { ok: false, state: "blocked" };
  const target = new URL(path, origin);
  if (target.origin !== origin || target.username || target.password) return { ok: false, state: "blocked" };
  const transport = target.protocol === "https:" ? https : http;
  // Use the validated address without a second lookup or a pooled socket.
  // The native HTTP client never follows a Location header.
  return new Promise<Reply>((resolve) => {
    const request = transport.get(target, {
      agent: false, family: 4, signal, headers,
      lookup: privateLookup(() => resolve({ ok: false, state: "blocked" })),
    }, async (response) => {
      const code = response.statusCode;
      if (code !== 200) {
        resolve({ ok: false, state: code === 401 || code === 403 ? "unauthorized" : "unavailable",
          challenge: code === 401 ? response.headers["www-authenticate"] : undefined });
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of response) {
          size += chunk.length;
          if (size > (inventory ? 1024 * 1024 : 64 * 1024)) {
            resolve({ ok: false, state: "unavailable" });
            return;
          }
          chunks.push(chunk);
        }
        const total = response.headers["x-total-count"];
        resolve({ ok: true, body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          total: typeof total === "string" ? total : undefined });
      } catch {
        resolve({ ok: false, state: "unavailable" });
      }
    });
    request.on("error", () => resolve({ ok: false, state: "offline" }));
  });
}

// A write uses the same private address checks as a status read, plus an
// independent opt-in. Do not follow redirects, forward raw errors or retry.
export async function writePrinter(
  { orgId, origin }: { orgId: string; origin: string },
  method: "PUT" | "POST" | "DELETE", path: string, headers: Record<string, string>, body: Buffer, signal: AbortSignal,
): Promise<{ code: number; body?: unknown } | undefined> {
  if (!dispatchAllowed(orgId, origin) || signal.aborted) return;
  const target = new URL(path, origin);
  if (target.origin !== origin || target.username || target.password) return;
  const transport = target.protocol === "https:" ? https : http;
  return new Promise(resolve => {
    const request = transport.request(target, {
      method, agent: false, family: 4, signal, lookup: privateLookup(() => resolve(undefined)),
      headers: { ...headers, "Content-Length": String(body.length) },
    }, async response => {
      const code = response.statusCode ?? 0;
      if (code < 200 || code >= 300) {
        response.destroy();
        return resolve({ code });
      }
      let length = 0;
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of response) {
          length += chunk.length;
          if (length > 65536) return resolve(undefined);
          chunks.push(chunk);
        }
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ code, body: text ? JSON.parse(text) : undefined });
      } catch {
        resolve(undefined);
      }
    });
    request.on("error", () => resolve(undefined));
    request.end(body);
  });
}
