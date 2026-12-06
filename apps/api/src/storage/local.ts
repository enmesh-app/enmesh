import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  PathConfinementError,
  ReadOnlyStorageError,
  type StorageDriver,
  type StorageObjectStat,
} from "./types.js";

export class LocalStorageDriver implements StorageDriver {
  readonly kind: "local_ro" | "local_rw";
  readonly isReadOnly: boolean;
  private readonly rootDir: string;

  constructor(rootDir: string, mode: "local_ro" | "local_rw") {
    this.rootDir = path.resolve(rootDir);
    this.kind = mode;
    this.isReadOnly = mode === "local_ro";
  }

  /**
   * Resolves a relative path safely inside `rootDir`, preventing `..` or symlink escapes.
   */
  resolveConfinedPath(relativePath: string): string {
    const cleaned = relativePath.replace(/^\/+/, "");
    const resolved = path.resolve(this.rootDir, cleaned);
    if (resolved !== this.rootDir && !resolved.startsWith(this.rootDir + path.sep)) {
      throw new PathConfinementError(`Path "${relativePath}" escapes root "${this.rootDir}"`);
    }
    return resolved;
  }

  async readStream(relativePath: string, range?: { start: number; end: number }): Promise<Readable> {
    const fullPath = this.resolveConfinedPath(relativePath);
    return fs.createReadStream(
      fullPath,
      range ? { start: range.start, end: range.end } : undefined,
    );
  }

  async readBytes(relativePath: string): Promise<Buffer> {
    const fullPath = this.resolveConfinedPath(relativePath);
    return fsp.readFile(fullPath);
  }

  async stat(relativePath: string): Promise<StorageObjectStat> {
    const fullPath = this.resolveConfinedPath(relativePath);
    const st = await fsp.stat(fullPath);
    return {
      relativePath: relativePath.replace(/^\/+/, ""),
      sizeBytes: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
    };
  }

  async *listObjects(prefix = ""): AsyncIterable<StorageObjectStat> {
    const startDir = prefix ? this.resolveConfinedPath(prefix) : this.rootDir;
    const exists = await fsp
      .access(startDir)
      .then(() => true)
      .catch(() => false);
    if (!exists) return;

    const stack: string[] = [startDir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      const entries = await fsp.readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          const st = await fsp.stat(full);
          const rel = path.relative(this.rootDir, full).split(path.sep).join("/");
          yield {
            relativePath: rel,
            sizeBytes: st.size,
            mtimeMs: Math.floor(st.mtimeMs),
          };
        }
      }
    }
  }

  async writeBytes(relativePath: string, data: Buffer): Promise<StorageObjectStat> {
    if (this.isReadOnly) {
      throw new ReadOnlyStorageError(
        `Refusing to write "${relativePath}" to read-only local/NAS source`,
      );
    }
    const fullPath = this.resolveConfinedPath(relativePath);
    await fsp.mkdir(path.dirname(fullPath), { recursive: true });
    await fsp.writeFile(fullPath, data);
    const st = await fsp.stat(fullPath);
    return {
      relativePath: relativePath.replace(/^\/+/, ""),
      sizeBytes: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
    };
  }

  async deleteObject(relativePath: string): Promise<void> {
    if (this.isReadOnly) {
      throw new ReadOnlyStorageError(
        `Refusing to delete "${relativePath}" from read-only local/NAS source`,
      );
    }
    const fullPath = this.resolveConfinedPath(relativePath);
    await fsp.unlink(fullPath);
  }
}
