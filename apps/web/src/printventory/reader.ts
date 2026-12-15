import { backupWorkshop, jsonWorkshop, type WorkshopPreview } from "./workshop-reader.js";
import type { Database } from "sql.js";
import { PrintventoryRecordSchema, type PrintventoryRecord } from "@enmesh/shared";

export const MAX_BYTES = 128 * 1024 * 1024;
const MAX_MODELS = 50_000;
export interface Model {
  filePath: string;
  size?: number;
  removed: boolean;
  record: PrintventoryRecord;
}
export interface Catalog {
  format: "backup" | "json";
  models: Model[];
  workshop: WorkshopPreview;
}

function model(raw: unknown, backup: boolean): Model {
  if (!raw || typeof raw !== "object" || !("filePath" in raw) || typeof raw.filePath !== "string"
      || !raw.filePath || raw.filePath.length > 8192) throw Error("Invalid model path");
  const record = PrintventoryRecordSchema.parse(raw);
  // Never import a local source path, a URL with credentials or an executable scheme.
  if (record.source) {
    try {
      const url = new URL(record.source);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error();
      url.search = "";
      url.hash = "";
      record.source = url.href;
    } catch { record.source = null; }
  }
  return {
    filePath: raw.filePath.replaceAll("\\", "/"),
    size: backup && "size" in raw && typeof raw.size === "number" ? raw.size : undefined,
    removed: backup && "deleted_at" in raw && raw.deleted_at != null,
    record,
  };
}

export function readJson(text: string): Catalog {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== "object" || !("version" in data) || data.version !== "1.0"
      || !("models" in data) || !Array.isArray(data.models) || data.models.length > MAX_MODELS) {
    throw Error("Expected a Printventory 1.0 library export");
  }
  return { format: "json", workshop: jsonWorkshop(data), models: data.models.map(row => model(row, false)) };
}

export function readBackup(db: Database): Catalog {
  db.run("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA hard_heap_limit=268435456;");
  const models = new Map<number, Model>();
  // Fixed queries read only catalog and workshop fields. Skip device configuration and thumbnails.
  function each(sql: string, limit: number, consume: (row: Record<string, unknown>) => void) {
    const stmt = db.prepare(sql);
    try {
      while (stmt.step()) {
        if (--limit < 0) throw Error("Too many records");
        consume(stmt.getAsObject());
      }
    } finally { stmt.free(); }
  }
  const tables = new Set<string>();
  const required = new Set(["models", "tags", "model_tags", "collections", "collection_models", "print_events"]);
  each("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'", 500, row => {
    tables.add(String(row.name));
    required.delete(String(row.name));
  });
  if (required.size) throw Error("Unsupported backup schema");
  each(`SELECT id,filePath,size,deleted_at,designer,source,notes,parentModel,license,rating,favorite,
    print_status,print_count,last_printed_at FROM models`, MAX_MODELS, row => {
    if (typeof row.id !== "number" || models.has(row.id)) throw Error("Invalid model ID");
    models.set(row.id, model(row, true));
  });
  for (const [field, query] of [
    ["tags", "SELECT m.model_id,t.name FROM model_tags m JOIN tags t ON t.id=m.tag_id"],
    ["collections", "SELECT m.model_id,c.name FROM collection_models m JOIN collections c ON c.id=m.collection_id"],
  ] as const) {
    each(query, 250_000, row => {
      const list = models.get(Number(row.model_id))?.record[field];
      if (list) {
        if (typeof row.name !== "string" || row.name.includes("\0") || row.name.length > 512 || list.length >= 500) throw Error("Invalid label");
        list.push(row.name);
      }
    });
  }
  each("SELECT model_id,printed_at,outcome,quantity,notes FROM print_events ORDER BY printed_at DESC,id DESC",
    250_000, row => {
      const list = models.get(Number(row.model_id))?.record.printEvents;
      if (list) {
        if (list.length >= 5000) throw Error("Too many events");
        list.push(PrintventoryRecordSchema.shape.printEvents.unwrap().element.parse(row));
      }
    });
  return { format: "backup", workshop: backupWorkshop(tables, each), models: [...models.values()] };
}
