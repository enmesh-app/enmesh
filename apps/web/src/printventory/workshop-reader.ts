import { WorkshopRecordSchema, type WorkshopRecord } from "@enmesh/shared";
import { translateSearch } from "./translate.js";

type Row = Record<string, unknown>;
export type WorkshopPreview = { items: WorkshopRecord[]; warnings: string[] };
const limit = 10_000;
function add(out: WorkshopPreview, row: Row) {
  if (out.items.length + out.warnings.length >= limit) throw Error("Too many workshop records");
  const parsed = WorkshopRecordSchema.safeParse(row);
  if (parsed.success) out.items.push(parsed.data);
  else out.warnings.push(`Skipped invalid ${row.kind} record · ${parsed.error.issues[0]?.path.join(".")}`);
}
function optional(value: unknown) {
  return typeof value === "string" && !value.trim() ? null : value ?? null;
}
function part(out: WorkshopPreview, row: Row) {
  add(out, { kind: "part", name: row.name, quantity: row.quantity, lowStock: optional(row.low_stock),
    notes: optional(row.notes), category: optional(row.category), unit: optional(row.unit) });
}
function service(out: WorkshopPreview, row: Row, printer: unknown) {
  add(out, { kind: "service", name: optional(row.title) ?? row.maintenance_type, description: optional(row.description),
    date: row.performed_at, type: optional(row.maintenance_type), printer });
}
function reminder(out: WorkshopPreview, row: Row, printer: unknown) {
  add(out, { kind: "reminder", name: row.title, description: optional(row.notes), date: row.due_date,
    type: optional(row.maintenance_type), status: optional(row.status), intervalDays: optional(row.interval_days),
    lastCompleted: optional(row.last_completed_at), printer });
}
function list(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(row => row && typeof row === "object") : [];
}
export function jsonWorkshop(data: Row): WorkshopPreview {
  const out: WorkshopPreview = { items: [], warnings: [] };
  const printers = list(data.printers);
  const parts = list(data.parts);
  const total = printers.reduce((n, p) => n + list(p.maintenanceLogs).length + list(p.maintenanceReminders).length, parts.length);
  if (total > limit) {
    out.warnings.push("Workshop preview exceeds 10,000 records. Model files are still available.");
    return out;
  }
  for (const row of parts) part(out, row);
  for (const printer of printers) {
    for (const row of list(printer.maintenanceLogs)) service(out, row, printer.nickname);
    for (const row of list(printer.maintenanceReminders)) reminder(out, row, printer.nickname);
  }
  // Per-event filaments and hardware describe past usage, never current balances.
  return out;
}

type Each = (sql: string, max: number, visit: (row: Row) => void) => void;
export function backupWorkshop(tables: Set<string>, each: Each): WorkshopPreview {
  const out: WorkshopPreview = { items: [], warnings: [] };
  function read(table: string, sql: string, visit: (row: Row) => void) {
    if (!tables.has(table)) return;
    const start = out.items.length;
    try { each(sql, limit, visit); }
    catch {
      out.items.length = start;
      out.warnings.push(`Cannot read ${table}. Unsupported fields or more than 10,000 workshop records.`);
    }
  }
  read("saved_searches", "SELECT name,state_json FROM saved_searches", row => {
    const { reasons, query } = translateSearch(String(row.state_json));
    if (query) add(out, { kind: "search", name: row.name, query });
    else out.warnings.push(`${row.name} · Unsupported rules: ${reasons.join(", ")}`);
  });
  read("parts", "SELECT name,quantity,category,unit,notes,low_stock FROM parts", row => part(out, row));
  read("filaments", `SELECT name,vendor,material,color_hex,remaining_weight_g,price_per_kg,low_stock_g,spoolman_id
    FROM filaments`, row => {
    add(out, { kind: "spool", name: row.name, vendor: optional(row.vendor), material: optional(row.material),
      color: optional(row.color_hex), remainingGrams: row.remaining_weight_g, pricePerKg: row.price_per_kg,
      lowStockGrams: row.low_stock_g, spoolmanId: row.spoolman_id });
  });
  if (tables.has("printers")) {
    read("printer_maintenance_logs", `SELECT p.nickname,l.maintenance_type,l.title,l.description,l.performed_at
      FROM printer_maintenance_logs l LEFT JOIN printers p ON p.id=l.printer_id`, row => service(out, row, row.nickname));
    read("printer_maintenance_reminders", `SELECT p.nickname,r.title,r.due_date,r.status,r.interval_days,
      r.last_completed_at,r.maintenance_type,r.notes FROM printer_maintenance_reminders r
      LEFT JOIN printers p ON p.id=r.printer_id`, row => reminder(out, row, row.nickname));
  }
  return out;
}
