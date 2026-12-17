import { CaptureProjectResults, isCaptureWebPage, PatreonStatusResults } from "@enmesh/shared";
import type { GuideSource, CaptureCandidates, CaptureSuggestions, CompleteCapture } from "@enmesh/shared";
import { webUrl } from "./browser.js";

const CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_MODEL_BYTES = 64 * 1024 * 1024;
export const MAX_COVER_BYTES = 8 * 1024 * 1024;

export interface Connection {
  hub: string;
  key: string;
  workspaceId: string;
  workspaceName: string;
  canFindCaptureProjects?: boolean;
}

interface PairingResponse {
  activeOrgId: string;
  canCapture?: boolean;
  canFindCaptureProjects?: boolean;
  organizations: { id: string; name: string }[];
}

export class HubError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "Hub rejected the API key."
        : status === 403
          ? "Hub requires a Capture API key for this workspace."
          : status === 413
            ? "The file is larger than the Hub limit."
            : status === 415
              ? "Hub does not support this file format."
              : status === 409
                ? "Hub could not complete this upload."
                : `Hub returned HTTP ${status}.`,
    );
  }
}

export function hubOrigin(value: string) {
  const url = webUrl(value.trim());
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter the Hub origin without a path or query.");
  }
  return url.origin;
}

async function hubFetch(
  connection: Pick<Connection, "hub" | "key"> & { workspaceId?: string },
  path: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  headers.set("X-API-Key", connection.key);
  if (connection.workspaceId) headers.set("X-Enmesh-Org-Id", connection.workspaceId);
  const response = await fetch(`${connection.hub}${path}`, {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: init.signal ?? AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new HubError(response.status);
  return response;
}

export async function saveGuideSource(connection: Connection, modelSetId: string, source: GuideSource) {
  const response = await hubFetch(connection, "/api/v1/storage/captures/source", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelSetId, source }),
  });
  return (await response.json()) as { status: "unchanged" | "saved" };
}

export async function pair(hub: string, key: string): Promise<Connection> {
  if (!/^enm_[A-Za-z0-9_-]+$/.test(key))
    throw new Error("Enter a Capture API key that starts with enm_.");
  const response = await hubFetch({ hub, key }, "/api/v1/auth/me");
  const who = (await response.json()) as PairingResponse;
  const workspace = who.organizations?.find((org) => org.id === who.activeOrgId);
  if (!who.canCapture || !workspace)
    throw new Error("Create a Capture API key in the Hub workspace first.");
  return { hub, key, workspaceId: workspace.id, workspaceName: workspace.name,
    canFindCaptureProjects: who.canFindCaptureProjects };
}

export async function findProjects(connection: Connection, project: string, search: string) {
  const response = await hubFetch(connection, "/api/v1/storage/captures/projects", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project, search }),
  });
  return CaptureProjectResults.parse(await response.json());
}

export async function checkPatreonPosts(connection: Connection, postIds: string[]) {
  const response = await hubFetch(connection, "/api/v1/storage/captures/patreon/status", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ postIds }),
  });
  return PatreonStatusResults.parse(await response.json()).items;
}

export async function linkPatreonPost(connection: Connection, postId: string, linkedModelSetId: string) {
  await hubFetch(connection, "/api/v1/storage/captures/patreon/link", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ postId, linkedModelSetId }),
  });
}

function base64(text: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

export interface Upload {
  path: string;
  file: File;
}

export async function createUpload(connection: Connection, file: File): Promise<Upload> {
  if (!file.size || file.size > MAX_MODEL_BYTES)
    throw new Error("Choose a file between 1 byte and 64 MiB.");
  const response = await hubFetch(connection, "/api/v1/storage/upload", {
    method: "POST",
    headers: {
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(file.size),
      "Upload-Metadata": `filename ${base64(file.name)}`,
    },
  });
  await response.arrayBuffer();
  const path = response.headers.get("Location") ?? "";
  if (!/^\/api\/v1\/storage\/upload\/[A-Za-z0-9_-]{24}$/.test(path)) {
    throw new Error("Hub returned an invalid upload location.");
  }
  return { path, file };
}

async function readOffset(response: Response, max: number) {
  await response.arrayBuffer();
  const header = response.headers.get("Upload-Offset") ?? "";
  const offset = Number(header);
  if (!/^\d+$/.test(header) || !Number.isSafeInteger(offset) || offset > max) {
    throw new Error("Hub returned an invalid upload offset.");
  }
  return offset;
}

export async function uploadChunks(
  connection: Connection,
  { path, file }: Upload,
  progress: (sent: number) => void,
) {
  const head = () =>
    hubFetch(connection, path, { method: "HEAD", headers: { "Tus-Resumable": "1.0.0" } });
  let offset = await readOffset(await head(), file.size);
  progress(offset);
  while (offset < file.size) {
    const end = Math.min(offset + CHUNK_BYTES, file.size);
    try {
      const response = await hubFetch(connection, path, {
        method: "PATCH",
        headers: {
          "Tus-Resumable": "1.0.0",
          "Upload-Offset": String(offset),
          "Content-Type": "application/offset+octet-stream",
        },
        body: file.slice(offset, end),
      });
      if ((await readOffset(response, file.size)) !== end) {
        throw new Error("Hub did not confirm the upload chunk.");
      }
    } catch (err) {
      // A response can be lost after the server commits the chunk.
      if (err instanceof HubError && err.status !== 409) throw err;
      if ((await readOffset(await head(), file.size)) !== end) throw err;
    }
    offset = end;
    progress(offset);
  }
}

export function uploadId(upload: Upload) {
  return upload.path.slice(upload.path.lastIndexOf("/") + 1);
}

export async function completeCapture(connection: Connection, metadata: CompleteCapture) {
  const result = await hubFetch(connection, "/api/v1/storage/captures", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(metadata),
  });
  const { modelSetId, unchanged } = (await result.json()) as { modelSetId?: string; unchanged?: boolean };
  if (!modelSetId || !/^[a-f0-9-]{36}$/i.test(modelSetId))
    throw new Error("Hub did not confirm the capture.");
  return { modelSetId, unchanged: unchanged === true };
}

export async function suggestCaptureMetadata(connection: Connection, candidates: CaptureCandidates) {
  const suggest = (body: CaptureCandidates) => hubFetch(connection, "/api/v1/storage/captures/suggestions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const { titles, creators } = candidates;
  const response = await suggest({ titles, creators }).catch((error: unknown) => {
    if (!(error instanceof HubError) || error.status !== 400) throw error;
    // Older Hub releases require plain strings and a merchantLabels field.
    const toText = (candidate: CaptureCandidates["titles"][number]) =>
      typeof candidate === "string" ? candidate : candidate.value;
    return suggest({ titles: titles.map(toText), creators: creators.map(toText), merchantLabels: [] });
  });
  return (await response.json()) as CaptureSuggestions;
}

export async function downloadFile(url: URL, maxBytes: number, filename?: string): Promise<File> {
  // The browser supplies site cookies. Hub credentials are absent from this request.
  const response = await fetch(url, {
    credentials: "include",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.timeout(120000),
  });
  if ([401, 403, 410].includes(response.status)) {
    throw new Error(`The site denied access (HTTP ${response.status}). Sign in again or select a local file. Earlier saves are safe.`);
  }
  if (!response.ok || !response.body) throw new Error(`The download failed (HTTP ${response.status}).`);
  const contentType = response.headers.get("Content-Type") ?? "";
  if (/^(text\/html|application\/xhtml\+xml)/i.test(contentType)) {
    throw new Error(
      "The download returned a web page. Sign in to the source site or select a local file.",
    );
  }
  const chunks: ArrayBuffer[] = [];
  const prefix = new Uint8Array(4096);
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size < prefix.length) prefix.set(value.subarray(0, prefix.length - size), size);
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error(`The download exceeds ${maxBytes / 1024 / 1024} MiB.`);
      }
      chunks.push(Uint8Array.from(value).buffer);
    }
  } finally {
    reader.releaseLock();
  }
  // Expired download links can redirect to a login form served as binary data.
  if (isCaptureWebPage(prefix)) {
    throw new Error("The download returned a web page. Sign in to the source site or select a local file.");
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const filenameStar = /filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(disposition)?.[1];
  const basicName = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(disposition);
  const pathName = new URL(response.url || url.href).pathname.split("/").pop();
  let name = filename ?? basicName?.[1] ?? basicName?.[2]?.trim() ?? decodeURIComponent(pathName ?? "");
  if (!filename && filenameStar) {
    try {
      name = decodeURIComponent(filenameStar.trim());
    } catch {
      /* Keep the fallback name. */
    }
  }
  if (!name || !size)
    throw new Error("The download is empty or has no filename. Enter a model filename.");
  return new File(chunks, name.replace(/[\\/]/g, "_"), { type: contentType });
}
