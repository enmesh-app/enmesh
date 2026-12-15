import type { CompleteCapture } from "@enmesh/shared";
import {
  completeCapture, createUpload, downloadFile, HubError, MAX_COVER_BYTES, MAX_MODEL_BYTES,
  uploadChunks, uploadId, type Connection, type Upload,
} from "./client.js";

export interface Choice {
  source: File | URL;
  label: string;
  filename?: string;
}

export interface Transfer extends Choice {
  uploading?: Upload;
  uploadId?: string;
  saved?: boolean;
  failed?: boolean;
}

export interface Batch {
  files: Transfer[];
  metadata: Omit<CompleteCapture, "uploadId" | "coverUploadId">;
  cover?: URL;
  coverUploadId?: string;
  destination?: string;
}

export function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "The connection failed. Check the address and try again.";
}

export function requiredOrigins(batch: Batch) {
  const urls: URL[] = [];
  if (batch.cover && !batch.coverUploadId && !batch.destination) urls.push(batch.cover);
  for (const file of batch.files) {
    if (!file.saved && !file.uploadId && !file.uploading && file.source instanceof URL) urls.push(file.source);
  }
  return urls;
}

// Only one remote model is held in memory. Keep the completed upload ID across
// retries so a lost completion response cannot create another copy.
export async function transferFiles(connection: Connection, batch: Batch,
  report: (file: Transfer, message: string) => void) {
  for (const file of batch.files) {
    if (file.saved) continue;
    file.failed = false;
    try {
      if (!file.uploadId) {
        const { source, filename } = file;
        report(file, source instanceof URL ? "Downloading…" : "Preparing…");
        if (!file.uploading) {
          const model = source instanceof URL ? await downloadFile(source, MAX_MODEL_BYTES, filename)
            : filename ? new File([source], filename, { type: source.type }) : source;
          file.uploading = await createUpload(connection, model);
        }
        const upload = file.uploading;
        await uploadChunks(connection, upload, sent =>
          report(file, `Uploading · ${Math.round(100 * sent / upload.file.size)}%`));
        file.uploadId = uploadId(upload);
        file.uploading = undefined;
      }
      if (batch.cover && !batch.destination && !batch.coverUploadId) {
        report(file, "Uploading cover…");
        const cover = await createUpload(connection, await downloadFile(batch.cover, MAX_COVER_BYTES, "cover.png"));
        await uploadChunks(connection, cover, () => {});
        batch.coverUploadId = uploadId(cover);
      }
      report(file, "Saving…");
      const result = await completeCapture(connection, {
        ...batch.metadata, uploadId: file.uploadId,
        coverUploadId: batch.destination ? undefined : batch.coverUploadId,
      });
      if (batch.destination && result.modelSetId !== batch.destination) {
        throw new Error("Hub returned a different Model Set. Check the destination.");
      }
      batch.destination = result.modelSetId;
      file.saved = true;
      report(file, result.unchanged ? "Already saved" : "Saved");
    } catch (error) {
      file.failed = true;
      // Do not retain a batch of large remote downloads after a partial failure.
      if ((batch.files.length > 1 && file.source instanceof URL) ||
          (error instanceof HubError && [404, 409, 410].includes(error.status))) {
        file.uploading = undefined;
      }
      // A stale upload needs fresh bytes. Other errors can retry confirmation alone.
      if (error instanceof HubError && error.status === 409) {
        file.uploadId = undefined;
        batch.coverUploadId = undefined;
      }
      report(file, errorText(error));
    }
  }
}
