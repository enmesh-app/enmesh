import http from "node:http";
import { BlockList, isIPv4 } from "node:net";
import { z } from "zod";

const privateIps = new BlockList();
privateIps.addSubnet("10.0.0.0", 8);
privateIps.addSubnet("172.16.0.0", 12);
privateIps.addSubnet("192.168.0.0", 16);
const sourceSchema = z.array(z.object({
  orgId: z.uuid(), printerId: z.uuid(), url: z.url(),
}).strict()).max(500);

export function cameraSources() {
  let raw: unknown;
  try { raw = JSON.parse(process.env.ENMESH_CAMERA_SOURCES || "[]"); }
  catch { return []; }
  const parsed = sourceSchema.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.filter(row => {
    const url = new URL(row.url);
    return url.protocol === "http:" && !url.username && !url.password && !url.hash &&
      isIPv4(url.hostname) && privateIps.check(url.hostname) && url.port !== "0";
  });
}

export async function readCamera(url: string): Promise<{ bytes: Buffer; contentType: string }> {
  if (!cameraSources().some(source => source.url === url)) throw new Error("Camera not approved");
  return new Promise((resolve, reject) => {
    const req = http.get(url, { signal: AbortSignal.timeout(5000), timeout: 4000, agent: false }, res => {
      const contentType = res.headers["content-type"]?.split(";")[0]?.toLowerCase() || "";
      if (res.statusCode !== 200 || !["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        res.destroy();
        reject(new Error("Camera response refused"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_048_576) { req.destroy(new Error("Camera frame too large")); return; }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ bytes: Buffer.concat(chunks), contentType }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Camera timed out")));
    req.on("error", reject);
  });
}
