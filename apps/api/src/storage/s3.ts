import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import type { StorageDriver, StorageObjectStat } from "./types.js";

export interface S3DriverOptions {
  bucket: string;
  prefix?: string;
  endpoint?: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
}

export class S3StorageDriver implements StorageDriver {
  readonly kind = "s3" as const;
  readonly isReadOnly = false;
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(options: S3DriverOptions) {
    this.bucket = options.bucket;
    this.prefix = (options.prefix ?? "").replace(/^\/+|\/+$/g, "");
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle ?? true,
      credentials:
        options.accessKeyId && options.secretAccessKey
          ? {
              accessKeyId: options.accessKeyId,
              secretAccessKey: options.secretAccessKey,
            }
          : undefined,
    });
  }

  private toKey(relativePath: string): string {
    const cleaned = relativePath.replace(/^\/+/, "");
    return this.prefix ? `${this.prefix}/${cleaned}` : cleaned;
  }

  async readStream(relativePath: string, range?: { start: number; end: number }): Promise<Readable> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.toKey(relativePath),
        Range: range ? `bytes=${range.start}-${range.end}` : undefined,
      }),
    );
    if (!res.Body) {
      throw new Error(`S3 object body missing for ${relativePath}`);
    }
    return res.Body instanceof Readable
      ? res.Body
      : Readable.fromWeb(res.Body.transformToWebStream() as never);
  }

  async readBytes(relativePath: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.toKey(relativePath),
      }),
    );
    if (!res.Body) {
      throw new Error(`S3 object body missing for ${relativePath}`);
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async stat(relativePath: string): Promise<StorageObjectStat> {
    const res = await this.client.send(
      new HeadObjectCommand({
        Bucket: this.bucket,
        Key: this.toKey(relativePath),
      }),
    );
    return {
      relativePath: relativePath.replace(/^\/+/, ""),
      sizeBytes: Number(res.ContentLength ?? 0),
      mtimeMs: res.LastModified ? res.LastModified.getTime() : Date.now(),
    };
  }

  async *listObjects(prefix = ""): AsyncIterable<StorageObjectStat> {
    const fullPrefix = this.toKey(prefix);
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: fullPrefix || undefined,
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (!obj.Key || obj.Key.endsWith("/")) continue;
        const rel = this.prefix && obj.Key.startsWith(`${this.prefix}/`)
          ? obj.Key.slice(this.prefix.length + 1)
          : obj.Key;
        yield {
          relativePath: rel,
          sizeBytes: Number(obj.Size ?? 0),
          mtimeMs: obj.LastModified ? obj.LastModified.getTime() : Date.now(),
        };
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
  }

  async writeBytes(relativePath: string, data: Buffer): Promise<StorageObjectStat> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.toKey(relativePath),
        Body: data,
      }),
    );
    return {
      relativePath: relativePath.replace(/^\/+/, ""),
      sizeBytes: data.byteLength,
      mtimeMs: Date.now(),
    };
  }

  async deleteObject(relativePath: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: this.toKey(relativePath),
      }),
    );
  }
}
