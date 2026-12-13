import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { ProjectReportSchema, type ProjectReport, type ProjectSlicer } from "@enmesh/shared";
import { LocalStorageDriver } from "./local.js";
import { collectStreamToBuffer, openArchiveMemberFromBuffer, type StorageDriver } from "./index.js";

const limit = 128 * 1024 * 1024;
const commands = { orcaslicer: "orca", bambustudio: "bambu", prusaslicer: "prusa" } as const;
const version = "p1";
type Result = { bytes: Buffer; report: ProjectReport; format: string };
type Entry = { id: string; orgId: string; relativePath: string; parentArchiveId: string | null; innerPath: string | null };

export class ProjectError extends Error {
  constructor(message: string, readonly status: 409 | 413 | 422 | 503) { super(message); }
}

// No shell, user paths, database credentials or writable library access in the converter.
function convert(input: Buffer, target: ProjectSlicer, plateId?: number): Promise<Omit<Result, "format">> {
  const executable = process.env.ENMESH_GEOMETRY_BIN || "enmesh-geometry-worker";
  const linux = process.platform === "linux";
  const args = ["convert-3mf", "--to", commands[target], "--pipe"];
  if (plateId !== undefined) args.push(String(plateId));
  return new Promise((resolve, reject) => {
    const child = execFile(linux ? "prlimit" : executable,
      linux ? ["--as=2147483648", "--", executable, ...args] : args, {
        env: { PATH: process.env.PATH, TOKIO_WORKER_THREADS: "1" },
        encoding: "buffer", maxBuffer: limit, timeout: 60_000, killSignal: "SIGKILL",
      }, (error, stdout, stderr) => {
        if (error) {
          if (error.code === "ENOENT" || error.code === 127 || error.signal) {
            reject(new ProjectError("The converter is unavailable. Retry or download the original.", 503));
          } else {
            reject(new ProjectError("Hub could not prepare this project. Use a supported model 3MF or download the original.", 422));
          }
          return;
        }
        try {
          const report = ProjectReportSchema.parse(JSON.parse(stderr.toString("utf8")));
          if (!stdout.length || (report.original && !stdout.equals(input))) throw new Error();
          resolve({ report, bytes: stdout });
        } catch {
          reject(new ProjectError("Hub could not read the conversion report.", 422));
        }
      });
    // An early parser exit can close the input pipe. The callback reports its exit status.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

const cache = new Map<string, { expires: number; result: Result }>();
let active = 0;
function remember(key: string, result: Result) {
  const now = Date.now();
  let size = result.bytes.length;
  cache.delete(key);
  for (const [id, entry] of cache) {
    if (entry.expires <= now) cache.delete(id);
    else size += entry.result.bytes.length;
  }
  for (const [id, entry] of cache) {
    if (size <= limit && cache.size < 16) break;
    size -= entry.result.bytes.length;
    cache.delete(id);
  }
  cache.set(key, { expires: now + 10 * 60_000, result });
}

async function bounded(stream: ReturnType<StorageDriver["readStream"]>) {
  try {
    return await collectStreamToBuffer(await stream, limit);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Streamed file exceeds")) {
      throw new ProjectError("Choose a project and archive no larger than 128 MiB each.", 413);
    }
    throw new ProjectError("Hub cannot read this project. Make sure the original is available.", 422);
  }
}

// Like PDF extraction, this is a bounded, request-scoped operation. No background job or sidecar.
export async function prepareProject(driver: StorageDriver, entry: Entry, target: ProjectSlicer, expected?: string, plateId?: number) {
  if (active >= 2) throw new ProjectError("The converter is busy. Try again shortly.", 503);
  active++;
  try {
    if (driver instanceof LocalStorageDriver) {
      try {
        await driver.assertConfinedFile(entry.relativePath);
      } catch {
        throw new ProjectError("Choose a file inside the library.", 422);
      }
    }
    let input = await bounded(driver.readStream(entry.relativePath));
    if (entry.parentArchiveId) {
      if (!entry.innerPath) throw new ProjectError("Choose a model inside the archive.", 422);
      input = await bounded(openArchiveMemberFromBuffer(entry.relativePath, input, entry.innerPath));
    }
    const digest = createHash("sha256").update(input).digest("hex");
    const prefix = [version, target, ...(plateId === undefined ? [] : [plateId]), digest].join("-");
    const key = [entry.orgId, entry.id, prefix].join(":");
    const changed = new ProjectError("The project changed. Prepare it again before opening it.", 409);
    if (expected && !expected.startsWith(prefix + "-")) throw changed;
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) {
      if (expected && hit.result.format !== expected) throw changed;
      return { ...hit.result, cached: true };
    }
    const converted = await convert(input, target, plateId);
    const format = prefix + "-" + createHash("sha256").update(converted.bytes).digest("hex");
    if (expected && format !== expected) throw changed;
    const result = { ...converted, format };
    remember(key, result);
    return { ...result, cached: false };
  } finally {
    active--;
  }
}
