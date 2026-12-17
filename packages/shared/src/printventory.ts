import { z } from "zod";

export const IMPORT_LIMIT = 500;
export const IMPORT_BYTES = 4 * 1024 * 1024;

const text = (limit = 512) => z.string().max(limit).refine(value => !value.includes("\0"));
const optionalText = (limit?: number) => text(limit).nullish();
const count = z.number().int().nonnegative().max(2_147_483_647);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const relative = text(4096).min(1).refine(path =>
  !/[\\:\x00-\x1f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== ".."));

// Evidence from the source catalog never grants rights or changes the live file.
const sourceFile = z.object({
  format: z.enum(["printstash", "manyfold", "csv"]),
  path: relative,
  sha256: digest.optional(),
  modelId: optionalText(), fileId: optionalText(), version: optionalText(),
  revision: optionalText(), revisionStatus: optionalText(), revisionNotes: optionalText(4096),
  rightsHolder: optionalText(), usageRights: optionalText(), licenseSpdx: optionalText(2048),
});

export const PrintventoryRecordSchema = z.object({
  sourceFile: sourceFile.optional(),
  designer: optionalText(),
  source: optionalText(2048),
  notes: optionalText(32768),
  parentModel: optionalText(),
  license: optionalText(2048),
  rating: count.nullish(),
  favorite: z.union([z.literal(0), z.literal(1), z.boolean()]).nullish(),
  print_status: optionalText(128),
  print_count: count.nullish(),
  last_printed_at: optionalText(128),
  tags: z.array(text()).max(500).default([]),
  collections: z.array(text()).max(500).default([]),
  printEvents: z.array(z.object({
    printed_at: optionalText(128),
    outcome: text(128),
    quantity: count.nullish(),
    notes: optionalText(16384),
  })).max(5000).default([]),
});
export type PrintventoryRecord = z.infer<typeof PrintventoryRecordSchema>;

export const ImportPathSchema = z.object({ path: relative, member: relative.nullable() });
export type ImportPath = z.infer<typeof ImportPathSchema>;
const library = z.string().uuid();
export const ImportPreviewSchema = z.object({
  library,
  paths: z.array(ImportPathSchema).min(1).max(IMPORT_LIMIT),
}).strict().or(z.strictObject({ library, hashes: z.array(digest).min(1).max(IMPORT_LIMIT) }));
export const ImportTargetSchema = ImportPathSchema.extend({
  id: z.string().uuid(),
  size: z.number().int().nonnegative(),
  sha256: text(128).nullable(),
});
export const ImportApplySchema = z.object({
  library,
  format: z.enum(["backup", "json", "printstash", "manyfold", "csv"]),
  rows: z.array(ImportTargetSchema.extend({ record: PrintventoryRecordSchema })).min(1).max(IMPORT_LIMIT),
}).refine(({ format, rows }) => rows.every(row => {
  const source = row.record.sourceFile;
  if (format === "backup" || format === "json") return !source;
  if (!source || source.format !== format || (source.sha256 && source.sha256 !== row.sha256)) return false;
  if (format === "printstash") return !!source.sha256;
  return row.member === null && (row.path === source.path || row.path.endsWith("/" + source.path));
}));
export type ImportPreview = z.infer<typeof ImportPreviewSchema>;
export type ImportMatch = z.infer<typeof ImportTargetSchema> & { imported: boolean };
export type ImportApply = z.infer<typeof ImportApplySchema>;
export type ImportBatch = { id: string; format: string; date: string; count: number; library: string };
