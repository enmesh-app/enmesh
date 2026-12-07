import type { Readable } from "node:stream";
import type { StorageSourceKind } from "@enmesh/shared";

export class ReadOnlyStorageError extends Error {
  constructor(message = "Write operation rejected: storage source is strictly read-only") {
    super(message);
    this.name = "ReadOnlyStorageError";
  }
}

export class PathConfinementError extends Error {
  constructor(message = "Path escapes storage source root directory") {
    super(message);
    this.name = "PathConfinementError";
  }
}

export interface StorageObjectStat {
  relativePath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface StorageDriver {
  readonly kind: StorageSourceKind;
  readonly isReadOnly: boolean;

  readStream(relativePath: string, range?: { start: number; end: number }): Promise<Readable>;
  readBytes(relativePath: string): Promise<Buffer>;
  stat(relativePath: string): Promise<StorageObjectStat>;
  listObjects(prefix?: string): AsyncIterable<StorageObjectStat>;

  writeBytes(relativePath: string, data: Buffer): Promise<StorageObjectStat>;
  moveRecoverably(from: string, to: string): Promise<void>;
  deleteObject(relativePath: string): Promise<void>;
}
