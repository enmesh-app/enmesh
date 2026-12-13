import { z } from "zod";
import { detectFileFormat } from "./formats.js";
import { DimensionsMmSchema } from "./schemas.js";

export const NAS_SYNC_SCOPE = "nas:sync";
export const NAS_SYNC_PATH = "/api/v1/nas-sync";

const relativePath = z.string().min(1).max(1024).refine(value =>
  !/[\\:\u0000-\u001f\u007f]/u.test(value) &&
  new TextEncoder().encode(value).length <= 2048 &&
  value.split("/").every(segment => segment.length > 0 && !segment.startsWith(".")) &&
  detectFileFormat(value.split("/").at(-1)!) !== "unknown",
);
const identity = { runId: z.uuid(), relativePath, sha256: z.string().regex(/^[a-f0-9]{64}$/) };

export const NasSyncSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start") }),
  z.strictObject({
    action: z.literal("file"), ...identity,
    sizeBytes: z.int().nonnegative(), mtimeMs: z.int(),
  }),
  z.strictObject({
    action: z.literal("preview"), ...identity,
    png: z.base64().min(16).max(512 * 1024),
    dimensionsMm: DimensionsMmSchema.strict().refine(d => Object.values(d).every(v => v >= 0)),
  }),
  z.strictObject({ action: z.literal("finish"), runId: z.uuid(), count: z.int().nonnegative() }),
]);
export type NasSyncRequest = z.infer<typeof NasSyncSchema>;
