import { PrintventoryRecordSchema, type PrintventoryRecord } from "@enmesh/shared";
import type { Catalog, Model } from "./reader.js";

export const MAX_MODELS = 50_000;
type Row = Record<string, unknown>;
type Evidence = NonNullable<PrintventoryRecord["sourceFile"]>;

export function cleanSource(value: string | null | undefined) {
  if (!value) return value;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch { return null; }
}

function object(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.length > MAX_MODELS || !value.every(object)) throw Error("Invalid catalog");
  return value;
}
function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
function string(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

export function catalogBuilder(format: Evidence["format"]) {
  const models: Model[] = [];
  const skipped = new Set<string>();
  let skippedRows = 0;
  let remaining = 32 * 1024 * 1024;
  function skip(field: string) {
    skipped.add(skipped.size < 256 ? field.slice(0, 100) : "Additional fields");
  }
  return {
    skip,
    fields(row: Row, supported: string[]) {
      for (const [key, value] of Object.entries(row)) {
        if (value != null && !supported.includes(key)) skip(key);
      }
    },
    add(file: Omit<Evidence, "format">, data: Partial<PrintventoryRecord>, size?: number) {
      if (models.length + skippedRows >= MAX_MODELS) throw Error("Too many files");
      const source = cleanSource(data.source);
      const parsed = PrintventoryRecordSchema.safeParse({ ...data, source, sourceFile: { ...file, format } });
      if (!parsed.success || (format === "printstash" && !file.sha256)
        || (size !== undefined && (!Number.isSafeInteger(size) || size < 0))) {
        skippedRows++;
        return;
      }
      if (data.source && !source) skip("Invalid source link");
      // A single model can repeat large shared notes across thousands of resources.
      remaining -= JSON.stringify(parsed.data).length;
      if (remaining < 0) throw Error("Too much metadata");
      models.push({ filePath: file.path, size, removed: false, record: parsed.data });
    },
    finish(): Catalog {
      return { format, models, skippedRows, skippedFields: [...skipped].sort(), workshop: { items: [], warnings: [] } };
    },
  };
}

function printStash(data: Row) {
  if (data.export_version !== 2 || !object(data.app) || data.app.name !== "PrintStash") throw Error("Unknown export");
  const out = catalogBuilder("printstash");
  out.fields(data, ["export_version", "app", "models", "contents", "counts", "generated_at"]);
  const models = rows(data.models);
  let count = 0;
  for (const model of models) {
    out.fields(model, ["id", "name", "source_url", "description", "tags", "collection", "files"]);
    for (const file of rows(model.files)) {
      count++;
      out.fields(file, ["id", "model_id", "original_filename", "version", "size_bytes", "sha256",
        "revision_label", "revision_status", "revision_notes", "tags"]);
      if (file.model_id !== model.id) throw Error("Unexpected model ID");
      out.add({
        path: string(file.original_filename) ?? "", sha256: string(file.sha256)?.toLowerCase(),
        modelId: string(model.id), fileId: string(file.id), version: string(file.version),
        revision: string(file.revision_label), revisionStatus: string(file.revision_status), revisionNotes: string(file.revision_notes),
      }, {
        parentModel: string(model.name), source: string(model.source_url), notes: string(model.description),
        tags: [...new Set([...names(model.tags), ...names(file.tags)])],
        collections: typeof model.collection === "string" ? [model.collection] : [],
      }, typeof file.size_bytes === "number" ? file.size_bytes : NaN);
    }
  }
  if (!object(data.counts) || data.counts.models !== models.length || data.counts.files !== count) throw Error("Partial export");
  return out.finish();
}

export function readMetadata(data: Row) {
  if ("export_version" in data) return printStash(data);
  if (data.$schema !== "https://manyfold.app/profiles/0.0/datapackage.json") throw Error("Unknown profile");
  const out = catalogBuilder("manyfold");
  out.fields(data, ["$schema", "name", "title", "description", "caption", "resources", "keywords", "licenses", "contributors", "collections"]);
  const creators = rows(data.contributors ?? []).filter(item => names(item.roles).includes("creator"));
  const designer = creators.map(item => item.title).filter(Boolean).join(", ");
  const license = rows(data.licenses ?? []).map(item => item.name).filter(Boolean).join(", ");
  const collections = names(rows(data.collections ?? []).map(item => item.title));
  if (collections.length) out.skip("Collection links and notes");
  if (Array.isArray(data.contributors) && data.contributors.length) out.skip("Contributor links and non-creator roles");
  if (Array.isArray(data.licenses) && data.licenses.some(item => item.path)) out.skip("License links");
  for (const file of rows(data.resources)) {
    out.fields(file, ["path", "caption", "description"]);
    out.add({ path: string(file.path) ?? "" }, {
      parentModel: string(data.title) ?? string(data.name), designer, license, collections,
      tags: names(data.keywords),
      notes: [data.caption, data.description, file.caption, file.description].filter(v => typeof v === "string").join("\n"),
    });
  }
  return out.finish();
}
