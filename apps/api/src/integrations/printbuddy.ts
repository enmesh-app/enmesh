import crypto from "node:crypto";

const REQUEST_TIMEOUT_MS = 30_000;
const API_KEY_RE = /^[A-Za-z0-9._~-]+$/;

export class PrintbuddyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrintbuddyError";
  }
}

export class PrintbuddyRejectedError extends PrintbuddyError {
  constructor(message: string) {
    super(message);
    this.name = "PrintbuddyRejectedError";
  }
}

export class PrintbuddyPendingError extends PrintbuddyError {
  constructor(message: string) {
    super(message);
    this.name = "PrintbuddyPendingError";
  }
}

export class PrintbuddyAmbiguousUploadError extends PrintbuddyError {
  constructor(message: string) {
    super(message);
    this.name = "PrintbuddyAmbiguousUploadError";
  }
}

export function validatePrintbuddyOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PrintbuddyRejectedError("Printbuddy URL must be a valid origin");
  }

  const isLoopback =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]");
  const isHttps = parsed.protocol === "https:";

  if (
    (!isHttps && !isLoopback) ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    trimmed !== parsed.origin
  ) {
    throw new PrintbuddyRejectedError(
      "Printbuddy requires an exact HTTPS origin or a local loopback origin without paths or credentials",
    );
  }

  return parsed.origin;
}

export function isQueueableGcodeFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith(".gcode") || lower.endsWith(".gcode.3mf") || lower.endsWith(".bgcode");
}

export interface PrintbuddyHandoffOptions {
  baseUrl: string;
  publicOrigin?: string;
  apiKey?: string;
  folderId?: string;
  filename: string;
  bytes: Buffer;
  addToQueue?: boolean;
  reconcileOnly?: boolean;
}

export interface PrintbuddyHandoffResult {
  libraryFileId: number | string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  reconciled: boolean;
  queued: boolean;
  viewerUrl: string;
}

function buildAuthHeaders(apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  const trimmed = apiKey.trim();
  if (!API_KEY_RE.test(trimmed)) {
    throw new PrintbuddyRejectedError("Stored Printbuddy credential contains invalid characters");
  }
  return { "X-API-Key": trimmed };
}

async function fetchNoRedirect(
  url: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PrintbuddyError(`Printbuddy did not respond: ${(err as Error).message}`);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new PrintbuddyError(
      `Printbuddy attempted HTTP ${response.status} redirect; aborting without forwarding credentials`,
    );
  }

  return response;
}

async function readAndCompareUploadedFile(
  origin: string,
  fileId: number | string,
  expectedSha256: string,
  expectedSizeBytes: number,
  authHeaders: Record<string, string>,
): Promise<"match" | "mismatch"> {
  const res = await fetchNoRedirect(
    `${origin}/api/v1/library/files/${encodeURIComponent(String(fileId))}/download`,
    { method: "GET", headers: authHeaders },
  );
  if (!res.ok) {
    throw new PrintbuddyError(`Printbuddy readback check returned HTTP ${res.status}`);
  }
  const actual = Buffer.from(await res.arrayBuffer());
  const actualHash = crypto.createHash("sha256").update(actual).digest("hex");
  return actual.length === expectedSizeBytes && actualHash === expectedSha256
    ? "match"
    : "mismatch";
}

async function findVerifiedExistingFile(
  origin: string,
  filename: string,
  expectedSha256: string,
  expectedSizeBytes: number,
  folderId: string | undefined,
  authHeaders: Record<string, string>,
): Promise<number | string | null> {
  const query = folderId ? `?folder_id=${encodeURIComponent(folderId)}` : "";
  const listRes = await fetchNoRedirect(`${origin}/api/v1/library/files${query}`, {
    method: "GET",
    headers: authHeaders,
  });
  if (!listRes.ok) {
    throw new PrintbuddyError(`Printbuddy library listing returned HTTP ${listRes.status}`);
  }
  const rawJson = (await listRes.json().catch(() => null)) as unknown;
  const rows = Array.isArray(rawJson)
    ? rawJson
    : rawJson &&
        typeof rawJson === "object" &&
        Array.isArray((rawJson as { items?: unknown }).items)
      ? (rawJson as { items: unknown[] }).items
      : null;

  if (!rows) {
    throw new PrintbuddyError("Printbuddy returned an invalid library file list");
  }

  const candidateIds: Array<number | string> = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as { id?: unknown; filename?: unknown };
    if (rec.filename !== filename) continue;
    if (
      (typeof rec.id === "number" && Number.isInteger(rec.id) && rec.id > 0) ||
      (typeof rec.id === "string" && rec.id.trim().length > 0)
    ) {
      candidateIds.push(rec.id);
    }
  }

  if (candidateIds.length === 0) {
    return null;
  }

  let lastReadbackError: PrintbuddyError | null = null;
  for (const fileId of candidateIds) {
    try {
      const outcome = await readAndCompareUploadedFile(
        origin,
        fileId,
        expectedSha256,
        expectedSizeBytes,
        authHeaders,
      );
      if (outcome === "match") {
        return fileId;
      }
      // Clean HTTP 200 readback with different content means a different revision under the same name.
    } catch (err) {
      lastReadbackError = err instanceof PrintbuddyError ? err : new PrintbuddyError(String(err));
    }
  }

  if (lastReadbackError) {
    throw lastReadbackError;
  }
  return null;
}

export async function handoffFileToPrintbuddy(
  opts: PrintbuddyHandoffOptions,
): Promise<PrintbuddyHandoffResult> {
  if (opts.bytes.length === 0) {
    throw new PrintbuddyRejectedError("Cannot send an empty file to Printbuddy");
  }

  const origin = validatePrintbuddyOrigin(opts.baseUrl);
  const publicOrigin = opts.publicOrigin ? validatePrintbuddyOrigin(opts.publicOrigin) : origin;
  const authHeaders = buildAuthHeaders(opts.apiKey);

  if (opts.addToQueue && !isQueueableGcodeFilename(opts.filename)) {
    throw new PrintbuddyRejectedError(
      "Only .gcode, .gcode.3mf, or .bgcode files can be added to the Printbuddy queue",
    );
  }

  const sha256 = crypto.createHash("sha256").update(opts.bytes).digest("hex");
  const sizeBytes = opts.bytes.length;

  let libraryFileId = await findVerifiedExistingFile(
    origin,
    opts.filename,
    sha256,
    sizeBytes,
    opts.folderId,
    authHeaders,
  );
  let reconciled = libraryFileId !== null;

  if (libraryFileId === null) {
    if (opts.reconcileOnly) {
      throw new PrintbuddyPendingError(
        "Printbuddy has not registered the earlier upload yet; check its library before retrying",
      );
    }

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(opts.bytes)], { type: "application/octet-stream" }), opts.filename);
    if (opts.folderId) {
      form.append("folder_id", opts.folderId);
    }

    let uploadRes: Response | null = null;
    let uploadError: PrintbuddyError | null = null;

    try {
      uploadRes = await fetchNoRedirect(`${origin}/api/v1/library/files`, {
        method: "POST",
        headers: authHeaders,
        body: form,
      });
    } catch (err) {
      uploadError = err instanceof PrintbuddyError ? err : new PrintbuddyError(String(err));
    }

    if (uploadError || (uploadRes && uploadRes.status >= 500)) {
      const reconciledId = await findVerifiedExistingFile(
        origin,
        opts.filename,
        sha256,
        sizeBytes,
        opts.folderId,
        authHeaders,
      ).catch(() => null);
      if (reconciledId !== null) {
        libraryFileId = reconciledId;
        reconciled = true;
      } else {
        const detail = uploadError
          ? uploadError.message
          : `Printbuddy returned HTTP ${uploadRes!.status}`;
        throw new PrintbuddyAmbiguousUploadError(
          `${detail}; verify the Printbuddy library before sending again`,
        );
      }
    } else if (uploadRes && uploadRes.status >= 400 && uploadRes.status < 500) {
      throw new PrintbuddyRejectedError(`Printbuddy rejected upload with HTTP ${uploadRes.status}`);
    } else if (!uploadRes || !uploadRes.ok) {
      throw new PrintbuddyError(`Printbuddy returned unexpected HTTP ${uploadRes?.status ?? 0}`);
    } else {
      const receipt = (await uploadRes.json().catch(() => null)) as
        | { id?: unknown; filename?: unknown }
        | null;
      const recId = receipt?.id;
      const validId =
        (typeof recId === "number" && Number.isInteger(recId) && recId > 0) ||
        (typeof recId === "string" && recId.trim().length > 0);
      if (!validId || receipt?.filename !== opts.filename) {
        throw new PrintbuddyError("Printbuddy returned an invalid upload receipt");
      }
      const verifiedOutcome = await readAndCompareUploadedFile(
        origin,
        recId,
        sha256,
        sizeBytes,
        authHeaders,
      );
      if (verifiedOutcome !== "match") {
        throw new PrintbuddyError(
          "Printbuddy stored file failed SHA-256 and byte-length readback verification",
        );
      }
      libraryFileId = recId;
    }
  }

  let queued = false;
  if (opts.addToQueue) {
    const queueRes = await fetchNoRedirect(`${origin}/api/v1/library/files/add-to-queue`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ library_file_id: libraryFileId }),
    });
    if (!queueRes.ok) {
      throw new PrintbuddyError(`Printbuddy queue request returned HTTP ${queueRes.status}`);
    }
    queued = true;
  }

  return {
    libraryFileId,
    filename: opts.filename,
    sha256,
    sizeBytes,
    reconciled,
    queued,
    viewerUrl: `${publicOrigin}/gcode-viewer?library_file=${encodeURIComponent(String(libraryFileId))}`,
  };
}
