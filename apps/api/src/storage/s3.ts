import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCopyCommand,
  type CompletedPart,
  type HeadObjectCommandOutput,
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

  async moveRecoverably(from: string, to: string): Promise<void> {
    const head = async (key: string) => {
      try {
        return await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      } catch (err) {
        if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    };
    const source = this.toKey(from);
    const destination = this.toKey(to);
    const original = await head(source);
    const copy = await head(destination);
    if (!original && copy) return;
    if (!original?.ETag) throw new Error("The source object is missing.");
    // Identify our own copy after an interrupted copy/delete operation.
    if (copy && copy.Metadata?.["enmesh-move"] !== original.ETag.replaceAll('"', "")) {
      throw new Error("Another object occupies the destination.");
    }
    if (!copy) await this.copyForMove(source, destination, original, original.ETag);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: source, IfMatch: original.ETag }));
  }

  private async copyForMove(source: string, destination: string, original: HeadObjectCommandOutput, etag: string) {
    const target = { Bucket: this.bucket, Key: destination };
    const attributes = {
      Metadata: { ...original.Metadata, "enmesh-move": etag.replaceAll('"', "") },
      ContentType: original.ContentType, ContentDisposition: original.ContentDisposition,
      ContentEncoding: original.ContentEncoding, ContentLanguage: original.ContentLanguage,
      CacheControl: original.CacheControl, Expires: original.Expires,
    };
    const copy = {
      CopySource: [this.bucket, ...source.split("/")].map(encodeURIComponent).join("/"),
      CopySourceIfMatch: etag,
    };
    const size = original.ContentLength ?? 0;
    const partSize = Math.max(64 * 1024 * 1024, Math.ceil(size / 10000));
    if (size <= partSize) {
      await this.client.send(new CopyObjectCommand({
        ...target, ...copy, ...attributes, MetadataDirective: "REPLACE", IfNoneMatch: "*",
      }));
      return;
    }
    const { UploadId } = await this.client.send(new CreateMultipartUploadCommand({ ...target, ...attributes }));
    if (!UploadId) throw new Error("Storage did not start the multipart copy.");
    const upload = { ...target, UploadId };
    try {
      const parts: CompletedPart[] = [];
      for (let start = 0; start < size; start += partSize) {
        const PartNumber = parts.length + 1;
        const result = await this.client.send(new UploadPartCopyCommand({
          ...upload, ...copy, PartNumber,
          CopySourceRange: `bytes=${start}-${Math.min(start + partSize, size) - 1}`,
        }));
        if (!result.CopyPartResult?.ETag) throw new Error("Storage did not confirm the copied part.");
        parts.push({ PartNumber, ETag: result.CopyPartResult.ETag });
      }
      await this.client.send(new CompleteMultipartUploadCommand({
        ...upload, IfNoneMatch: "*", MultipartUpload: { Parts: parts },
      }));
    } catch (err) {
      await this.client.send(new AbortMultipartUploadCommand(upload)).catch(() => undefined);
      throw err;
    }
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
