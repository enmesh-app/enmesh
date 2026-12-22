import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import yauzl from "yauzl";
import { config } from "../config.js";
import { LocalStorageDriver } from "./local.js";
import { S3StorageDriver } from "./s3.js";
import { ReadOnlyStorageError, type StorageDriver } from "./types.js";

const execFileAsync = promisify(execFile);
const MAX_ARCHIVE_MEMBER_BYTES = 128 * 1024 * 1024;
const MAX_GUNZIP_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_EXTERNAL_ARCHIVE_BYTES = 256 * 1024 * 1024;

function externalArchiveKind(filename: string, bytes: Buffer): "7z" | "rar" | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".7z") && bytes.subarray(0, 6).equals(Buffer.from("377abcaf271c", "hex"))) return "7z";
  if (lower.endsWith(".rar") && bytes.subarray(0, 7).equals(Buffer.from("526172211a0700", "hex"))) return "rar";
  if (lower.endsWith(".rar") && bytes.subarray(0, 8).equals(Buffer.from("526172211a070100", "hex"))) return "rar";
  return null;
}

export * from "./local.js";
export * from "./s3.js";
export * from "./types.js";

export interface StorageSourceRecord {
  id: string;
  kind: "s3" | "local_ro" | "local_rw";
  configJson: Record<string, unknown>;
}

export function createStorageDriver(source: StorageSourceRecord): StorageDriver {
  // No local path exists for a remote catalog. Never fall back to the Hub data directory.
  if (source.configJson.nasSync === true) {
    const unavailable = async (): Promise<never> => { throw new ReadOnlyStorageError("The original stays on the NAS."); };
    return {
      kind: "local_ro", isReadOnly: true,
      readStream: unavailable, readBytes: unavailable, stat: unavailable,
      async *listObjects() { throw new ReadOnlyStorageError("Run the scanner on the NAS."); },
      writeBytes: unavailable, moveRecoverably: unavailable, deleteObject: unavailable,
    };
  }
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
 * Validates and normalizes an archive member path, rejecting zip-slip / traversal attempts.
 */
export function sanitizeArchiveInnerPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error("Invalid archive inner path");
  }
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (/^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Archive inner path contains drive prefix: "${rawPath}"`);
  }
  const rawSegments = normalized.split("/").filter((s) => s.length > 0);
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === ".") continue;
    if (seg === "..") {
      throw new Error(`Archive inner path traversal rejected: "${rawPath}"`);
    }
    cleanSegments.push(seg);
  }
  if (cleanSegments.length === 0) {
    throw new Error(`Archive inner path is empty: "${rawPath}"`);
  }
  return cleanSegments.join("/");
}

/**
 * Extracts a single member stream on-demand from a ZIP buffer without unpacking the whole archive.
 */
export function openZipMemberFromBuffer(zipBuffer: Buffer, innerPath: string): Promise<Readable> {
  const normalizedTarget = sanitizeArchiveInnerPath(innerPath);
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        return reject(err ?? new Error("Failed to open ZIP buffer"));
      }

      let found = false;

      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        let entryClean: string | null = null;
        try {
          entryClean = sanitizeArchiveInnerPath(entry.fileName);
        } catch {
          entryClean = null;
        }
        if (entryClean === normalizedTarget) {
          if (entry.uncompressedSize > MAX_ARCHIVE_MEMBER_BYTES) {
            zipfile.close();
            return reject(
              new Error(
                `Archive member "${innerPath}" exceeds ${MAX_ARCHIVE_MEMBER_BYTES} byte safety limit`,
              ),
            );
          }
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

function parseTarSize(field: Buffer): number {
  if (field.length === 0) return 0;
  // GNU base-256 encoding when high bit is set
  if (((field[0] ?? 0) & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < field.length; i++) {
      value = value * 256 + (field[i] ?? 0);
    }
    return value;
  }
  const text = field
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!text) return 0;
  const parsed = Number.parseInt(text, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parsePaxPath(paxBytes: Buffer): string | null {
  let pos = 0;
  while (pos < paxBytes.length) {
    const spaceIdx = paxBytes.indexOf(0x20, pos);
    if (spaceIdx <= pos) break;
    const lenText = paxBytes.subarray(pos, spaceIdx).toString("ascii");
    const recLen = Number.parseInt(lenText, 10);
    if (!Number.isFinite(recLen) || recLen <= 0 || pos + recLen > paxBytes.length) break;
    const payload = paxBytes.subarray(spaceIdx + 1, pos + recLen);
    const trimmed =
      payload.length > 0 && payload[payload.length - 1] === 0x0a
        ? payload.subarray(0, payload.length - 1)
        : payload;
    const record = trimmed.toString("utf8");
    if (record.startsWith("path=")) {
      return record.slice("path=".length);
    }
    pos += recLen;
  }
  return null;
}

function extractTarMemberFromBuffer(tarBuffer: Buffer, cleanTarget: string): Buffer {
  let offset = 0;
  let nextPaxPath: string | null = null;
  let nextGnuLongName: string | null = null;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    offset += 512;

    // Two 512-byte zero blocks signal EOF
    if (header.every((b) => b === 0)) {
      break;
    }

    const size = parseTarSize(header.subarray(124, 136));
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const paddedSize = Math.ceil(size / 512) * 512;
    if (offset + size > tarBuffer.length) {
      throw new Error("Truncated TAR archive");
    }

    if (typeFlag === "x") {
      nextPaxPath = parsePaxPath(tarBuffer.subarray(offset, offset + size));
      offset += paddedSize;
      continue;
    }
    if (typeFlag === "L") {
      nextGnuLongName = tarBuffer
        .subarray(offset, offset + size)
        .toString("utf8")
        .replace(/\0+$/, "");
      offset += paddedSize;
      continue;
    }

    const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const magic = header.subarray(257, 263).toString("ascii");
    const prefixRaw =
      magic === "ustar\0"
        ? header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "")
        : "";
    const rawEntryPath =
      nextPaxPath ?? nextGnuLongName ?? (prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw);
    nextPaxPath = null;
    nextGnuLongName = null;

    const isRegularFile = typeFlag === "\0" || typeFlag === "0";
    if (isRegularFile && rawEntryPath) {
      let entryClean: string | null = null;
      try {
        entryClean = sanitizeArchiveInnerPath(rawEntryPath);
      } catch {
        entryClean = null;
      }
      if (entryClean === cleanTarget) {
        if (size > MAX_ARCHIVE_MEMBER_BYTES) {
          throw new Error(
            `Archive member "${cleanTarget}" exceeds ${MAX_ARCHIVE_MEMBER_BYTES} byte safety limit`,
          );
        }
        return Buffer.from(tarBuffer.subarray(offset, offset + size));
      }
    }

    offset += paddedSize;
  }

  throw new Error(`Archive member "${cleanTarget}" not found in TAR`);
}

async function extractExternalArchiveMember(
  archiveFilename: string,
  archiveBuffer: Buffer,
  cleanTarget: string,
): Promise<Buffer> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-arch-"));
  const safeBase = path.basename(archiveFilename).replace(/[^\w.\-]/g, "_") || "archive.bin";
  const tmpFile = path.join(tmpDir, safeBase);
  try {
    await fs.writeFile(tmpFile, archiveBuffer);

    const candidates = [cleanTarget, `./${cleanTarget}`];
    for (const candidate of candidates) {
      try {
        const { stdout } = await execFileAsync("bsdtar", ["-xOf", tmpFile, "--", candidate], {
          encoding: "buffer",
          maxBuffer: MAX_ARCHIVE_MEMBER_BYTES,
          timeout: 30_000,
        });
        if (stdout.length > 0) {
          return stdout;
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          break;
        }
      }
    }

    for (const bin of ["7z", "7zz"]) {
      try {
        const { stdout } = await execFileAsync(bin, ["e", "-so", "-bd", "-spd", "--", tmpFile, cleanTarget], {
          encoding: "buffer",
          maxBuffer: MAX_ARCHIVE_MEMBER_BYTES,
          timeout: 30_000,
        });
        if (stdout.length > 0) {
          return stdout;
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          continue;
        }
      }
    }

    throw new Error(
      `Archive member "${cleanTarget}" could not be extracted from ${safeBase} (requires bsdtar or 7z)`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Extracts a single member stream on-demand from any supported archive format
 * (ZIP, TAR, TAR.GZ/TGZ, 7Z, RAR) without modifying read-only source storage.
 */
export async function openArchiveMemberFromBuffer(
  archiveFilename: string,
  archiveBuffer: Buffer,
  innerPath: string,
): Promise<Readable> {
  const cleanTarget = sanitizeArchiveInnerPath(innerPath);
  const lower = archiveFilename.toLowerCase();

  if (lower.endsWith(".zip")) {
    return openZipMemberFromBuffer(archiveBuffer, cleanTarget);
  }
  if (lower.endsWith(".tar")) {
    const memberBytes = extractTarMemberFromBuffer(archiveBuffer, cleanTarget);
    return Readable.from([memberBytes]);
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    const tarBuffer = zlib.gunzipSync(archiveBuffer, {
      maxOutputLength: MAX_GUNZIP_ARCHIVE_BYTES,
    });
    const memberBytes = extractTarMemberFromBuffer(tarBuffer, cleanTarget);
    return Readable.from([memberBytes]);
  }
  if (lower.endsWith(".7z") || lower.endsWith(".rar")) {
    if (process.env.ENMESH_EXTERNAL_ARCHIVES !== "1") {
      throw new Error("External 7z and RAR extraction is disabled. Set ENMESH_EXTERNAL_ARCHIVES=1 to enable it.");
    }
    if (archiveBuffer.length > MAX_EXTERNAL_ARCHIVE_BYTES) {
      throw new Error(`External archive exceeds ${MAX_EXTERNAL_ARCHIVE_BYTES} byte safety limit`);
    }
    if (!externalArchiveKind(archiveFilename, archiveBuffer)) {
      throw new Error("Archive contents do not match the 7z or RAR filename.");
    }
    const memberBytes = await extractExternalArchiveMember(
      archiveFilename,
      archiveBuffer,
      cleanTarget,
    );
    return Readable.from([memberBytes]);
  }

  // Fallback to ZIP for legacy callers without a recognized archive suffix
  return openZipMemberFromBuffer(archiveBuffer, cleanTarget);
}

export async function collectStreamToBuffer(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new Error(`Streamed file exceeds ${maxBytes} byte limit`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
