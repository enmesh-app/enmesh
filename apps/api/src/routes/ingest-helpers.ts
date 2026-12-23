import crypto from "node:crypto";
import type { Context } from "hono";
import { and, eq, ne } from "drizzle-orm";
import type { StudioRevisionFileRole } from "@enmesh/shared";
import { config } from "../config.js";
import { db, storageSources } from "../db/index.js";

export const MAX_INGEST_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_MANYFOLD_FILE_BYTES = 32 * 1024 * 1024;

export const ALLOWED_INGEST_EXTENSIONS = new Set([
  ".sc",
  ".step",
  ".stp",
  ".iges",
  ".igs",
  ".stl",
  ".3mf",
  ".obj",
  ".glb",
  ".gltf",
  ".ply",
  ".json",
  ".fcstd",
  ".py",
  ".gcode",
  ".bgcode",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".pdf",
  ".md",
  ".txt",
]);

const IDEMPOTENCY_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]+$/;

export function isValidIdempotencySegment(value: string): boolean {
  if (value === "." || value === ".." || value.includes("..")) {
    return false;
  }
  return IDEMPOTENCY_SEGMENT_RE.test(value);
}

export function validateRevisionIdempotencyKey(
  headerValue: string | undefined,
  projectId: string,
  revisionId: string,
): { ok: true; key: string } | { ok: false; error: string } {
  if (!isValidIdempotencySegment(projectId) || !isValidIdempotencySegment(revisionId)) {
    return {
      ok: false,
      error: "projectId and revisionId may only contain letters, digits, '.', '_', and '-'",
    };
  }
  const expected = `enmesh-rev:${projectId}:${revisionId}`;
  const actual = headerValue?.trim() ?? "";
  if (!actual) {
    return {
      ok: false,
      error: `Missing required Idempotency-Key header (expected "${expected}")`,
    };
  }
  if (actual !== expected) {
    return {
      ok: false,
      error: `Idempotency-Key "${actual}" must equal "${expected}"`,
    };
  }
  return { ok: true, key: actual };
}

function getAllowedExtension(lowerName: string, extensions = ALLOWED_INGEST_EXTENSIONS): string | null {
  if (extensions.has(".tar.gz") && lowerName.endsWith(".tar.gz")) return ".tar.gz";
  if (lowerName.endsWith(".gcode.3mf")) {
    return ".3mf";
  }
  const lastDot = lowerName.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === lowerName.length - 1) {
    return null;
  }
  const ext = lowerName.slice(lastDot);
  return extensions.has(ext) ? ext : null;
}

/**
 * Validates and normalizes an uploaded CAD/mesh bundle filename without allowing
 * directory separators, traversal segments, leading dots, or unsupported file extensions.
 */
export function sanitizeBundleFilename(raw: string): string | null {
  return sanitizeFilenameForExtensions(raw, ALLOWED_INGEST_EXTENSIONS);
}

export function sanitizeFilenameForExtensions(raw: string, extensions: Set<string>): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("/") || trimmed.includes("\\")) {
    return null;
  }
  if (trimmed === "." || trimmed === ".." || trimmed.includes("..") || trimmed.startsWith(".")) {
    return null;
  }
  const cleaned = trimmed.replace(/[^\w.\- ()+]/g, "_");
  if (!cleaned || cleaned.startsWith(".")) {
    return null;
  }
  const extension = getAllowedExtension(cleaned.toLowerCase(), extensions);
  if (!extension || !extensions.has(extension) || cleaned.length > 255) {
    return null;
  }
  return cleaned;
}

export function encodeStoragePathSegment(raw: string): string {
  const trimmed = raw.trim();
  const prefix =
    trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "id";
  const digest = crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 16);
  return `${prefix}-${digest}`;
}

export function inferArtifactRole(filename: string): StudioRevisionFileRole {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".gcode") || lower.endsWith(".bgcode") || lower.endsWith(".gcode.3mf")) {
    return "gcode";
  }
  if (lower.endsWith(".sc") || lower.endsWith(".fcstd")) {
    return "cad_source";
  }
  if (
    lower.endsWith(".step") ||
    lower.endsWith(".stp") ||
    lower.endsWith(".iges") ||
    lower.endsWith(".igs")
  ) {
    return "cad_interchange";
  }
  if (
    lower.endsWith(".stl") ||
    lower.endsWith(".3mf") ||
    lower.endsWith(".obj") ||
    lower.endsWith(".glb") ||
    lower.endsWith(".gltf") ||
    lower.endsWith(".ply")
  ) {
    return "preview_mesh";
  }
  if (lower.endsWith(".json") || lower.endsWith(".py")) {
    return "program";
  }
  return "attachment";
}

export function shouldEnqueueGeometryJob(format: string, category: string): boolean {
  // FCStd is a source attachment. Its companion mesh gets its own preview job.
  if (format === "fcstd") return false;
  return category === "gcode" || category === "mesh" || category === "cad" || format === "zip";
}

export function computeRevisionRequestHash(
  projectId: string,
  revisionId: string,
  files: Array<{ filename: string; sha256: string; sizeBytes: number }>,
): string {
  const canonical = {
    projectId,
    revisionId,
    files: [...files]
      .sort((a, b) => a.filename.localeCompare(b.filename))
      .map((f) => ({ filename: f.filename, sha256: f.sha256, sizeBytes: f.sizeBytes })),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function parseTusUploadMetadata(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx === -1) {
      result[trimmed.toLowerCase()] = "";
      continue;
    }
    const key = trimmed.slice(0, spaceIdx).trim().toLowerCase();
    const encoded = trimmed.slice(spaceIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = Buffer.from(encoded, "base64").toString("utf8");
    } catch {
      // Ignore malformed base64 values so callers can fail on missing metadata.
    }
  }
  return result;
}

export function extractUploadIdFromRef(ref: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  let candidatePath = trimmed;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      candidatePath = new URL(trimmed).pathname;
    } catch {
      return null;
    }
  }
  if (candidatePath.startsWith("/upload/")) {
    const id = candidatePath.slice("/upload/".length);
    return UPLOAD_ID_RE.test(id) ? id : null;
  }
  return UPLOAD_ID_RE.test(candidatePath) ? candidatePath : null;
}

export function resolvePublicOrigin(c: Context): string {
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
  if (host) {
    const proto =
      c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() ||
      (config.appOrigin.startsWith("https://") ? "https" : "http");
    return `${proto}://${host}`;
  }
  return config.appOrigin.replace(/\/+$/, "");
}

export async function findWritableManagedInbox(
  tx: Pick<typeof db, "select">,
  orgId: string,
) {
  const [source] = await tx
    .select()
    .from(storageSources)
    .where(
      and(
        eq(storageSources.orgId, orgId),
        eq(storageSources.isManagedInbox, true),
        ne(storageSources.kind, "local_ro"),
      ),
    )
    .limit(1);
  return source ?? null;
}
