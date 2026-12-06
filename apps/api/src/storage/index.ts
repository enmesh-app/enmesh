import path from "node:path";
import type { Readable } from "node:stream";
import yauzl from "yauzl";
import { config } from "../config.js";
import { LocalStorageDriver } from "./local.js";
import { S3StorageDriver } from "./s3.js";
import type { StorageDriver } from "./types.js";

export * from "./local.js";
export * from "./s3.js";
export * from "./types.js";

export interface StorageSourceRecord {
  id: string;
  kind: "s3" | "local_ro" | "local_rw";
  configJson: Record<string, unknown>;
}

export function createStorageDriver(source: StorageSourceRecord): StorageDriver {
  if (source.kind === "local_ro" || source.kind === "local_rw") {
    const rootPath = String(source.configJson.rootPath ?? config.dataDir);
    return new LocalStorageDriver(rootPath, source.kind);
  }

  const bucket = String(source.configJson.s3Bucket ?? config.s3.bucket ?? "");
  if (!bucket) {
    throw new Error(`Storage source ${source.id} is missing S3 bucket configuration`);
  }

  return new S3StorageDriver({
    bucket,
    prefix: source.configJson.s3Prefix ? String(source.configJson.s3Prefix) : undefined,
    endpoint: source.configJson.s3Endpoint
      ? String(source.configJson.s3Endpoint)
      : config.s3.endpoint,
    region: String(source.configJson.s3Region ?? config.s3.region),
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
    forcePathStyle: config.s3.forcePathStyle,
  });
}

export function createDerivativesDriver(): LocalStorageDriver {
  return new LocalStorageDriver(config.derivativesDir, "local_rw");
}

export function isAllowedLocalLibraryRoot(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return config.allowedLibraryRoots.some(
    (allowed) => resolved === allowed || resolved.startsWith(allowed + path.sep),
  );
}

/**
 * Extracts a single member stream on-demand from a ZIP buffer without unpacking the whole archive.
 */
export function openZipMemberFromBuffer(zipBuffer: Buffer, innerPath: string): Promise<Readable> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        return reject(err ?? new Error("Failed to open ZIP buffer"));
      }

      const normalizedTarget = innerPath.replace(/^\/+/, "");
      let found = false;

      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        if (entry.fileName.replace(/^\/+/, "") === normalizedTarget) {
          found = true;
          zipfile.openReadStream(entry, (streamErr, readStream) => {
            if (streamErr || !readStream) {
              zipfile.close();
              return reject(streamErr ?? new Error("Failed to open ZIP member stream"));
            }
            readStream.on("end", () => zipfile.close());
            resolve(readStream);
          });
        } else {
          zipfile.readEntry();
        }
      });

      zipfile.on("end", () => {
        if (!found) {
          reject(new Error(`Archive member "${innerPath}" not found in ZIP`));
        }
      });

      zipfile.on("error", reject);
    });
  });
}
