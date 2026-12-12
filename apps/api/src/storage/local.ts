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

  async assertConfinedFile(relativePath: string): Promise<void> {
    const root = await fsp.realpath(this.rootDir);
    const file = await fsp.realpath(this.resolveConfinedPath(relativePath));
    if (path.relative(root, file).split(path.sep)[0] === ".." || !(await fsp.stat(file)).isFile()) {
      throw new PathConfinementError();
    }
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

  async overlapsReadOnlyRoots(relativePaths: string[], readOnlyRoots: string[]): Promise<boolean> {
    // Resolve through the nearest existing ancestor, including when Trash does not exist yet.
    const canonical = async (filename: string): Promise<string> => {
      try {
        return await fsp.realpath(filename);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        return path.join(await canonical(path.dirname(filename)), path.basename(filename));
      }
    };
    const root = await canonical(this.rootDir);
    const locations = await Promise.all(relativePaths.map(relativePath =>
      canonical(this.resolveConfinedPath(relativePath)),
    ));
    if (locations.some(location => location !== root && !location.startsWith(root + path.sep))) {
      throw new PathConfinementError();
    }
    for (const root of readOnlyRoots) {
      const protectedPath = await canonical(path.resolve(root));
      if (locations.some(location => location === protectedPath || location.startsWith(protectedPath + path.sep))) {
        return true;
      }
    }
    return false;
  }

  async moveRecoverably(from: string, to: string): Promise<void> {
    if (this.isReadOnly) throw new ReadOnlyStorageError();
    const root = await fsp.realpath(this.rootDir);
    const confined = async (key: string, createTrashDir: boolean) => {
      const full = this.resolveConfinedPath(key);
      const directory = path.dirname(full);
      if (createTrashDir && directory === path.join(this.rootDir, ".enmesh-trash")) {
        await fsp.mkdir(directory, { recursive: true });
      }
      const parent = await fsp.realpath(directory);
      if (parent !== root && !parent.startsWith(root + path.sep)) throw new PathConfinementError();
      return path.join(parent, path.basename(full));
    };
    const source = await confined(from, false);
    const destination = await confined(to, true);
    const stat = async (filename: string) => {
      try {
        const item = await fsp.lstat(filename);
        if (!item.isFile()) throw new Error("Trash can move regular files only.");
        return item;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    };
    const original = await stat(source);
    const copy = await stat(destination);
    if (!original && copy) return; // A retry after unlink but before the database commit.
    if (!original) throw new Error("The source file is missing.");
    if (copy && (copy.dev !== original.dev || copy.ino !== original.ino)) {
      throw new Error("Another file occupies the destination.");
    }
    if (!copy) await fsp.link(source, destination);
    await fsp.unlink(source);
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
