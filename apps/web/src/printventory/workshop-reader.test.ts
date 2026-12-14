// @vitest-environment node
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { readBackup, readJson } from "./reader.js";
import { translateSearch } from "./translate.js";

describe("Printventory workshop preview", () => {
  it("rejects exclusions for free text even when the preference is nested separately", () => {
    const searchBoolTokens = [{ t: "clause", field: "all", value: "gear" }];
    for (const searchIncludeNotes of [false, 0, "0", "false"]) {
      const saved = { filters: { searchIncludeNotes }, searchBoolTokens };
      expect(translateSearch(JSON.stringify(saved))).toEqual({ query: null, reasons: ["exclude notes"] });
    }
    const searchTokens = [{ t: "filter", kind: "tag", value: "gear" }];
    expect(translateSearch(JSON.stringify({ searchTokens, searchIncludeNotes: false })).query).toBe('tag:"gear"');
  });

  it("keeps both STEP extensions and never turns conflicting formats into a union", () => {
    for (const value of ["step", "stp"]) {
      const searchTokens = [{ t: "filter", kind: "fileType", value }];
      expect(translateSearch(JSON.stringify({ searchTokens })).query).toBe("format:step format:stp");
      expect(translateSearch(JSON.stringify({ fileType: "obj", searchTokens })).query).toBeNull();
    }
    const tags = { t: "filterMulti", kind: "tag", values: ["gear", "drive"], combine: "AND" };
    expect(translateSearch(JSON.stringify({ searchTokens: [tags] })).query).toBe('tag:"gear" tag:"drive"');
    expect(translateSearch(JSON.stringify({ searchTokens: [{ ...tags, combine: "OR" }] })).query).toBeNull();
  });

  it("supports the short and nested forms, and refuses partial translations", () => {
    expect(translateSearch('{"search":"drive gear"}').query).toBe('"drive gear"');
    const search = { filters: { tags: ["red", "blue"], tagCombine: "AND", fileType: "3mf",
      searchTokens: [{ t: "clause", field: "all", value: "gear" }], designerInverted: false },
      multiFilterChips: { tags: ["red", "blue"], designer: [] }, multiFilterCombine: { tags: "AND" },
      numeric: { ratingGte: null }, sortOption: "date-desc", collectionId: null };
    expect(translateSearch(JSON.stringify(search)).query).toBe('tag:"red" tag:"blue" format:3mf "gear"');
    const result = translateSearch(JSON.stringify({ ...search, numeric: { ratingGte: 0, sizeGt: 100 }, collectionId: 2 }));
    expect(result.query).toBeNull();
    expect(result.reasons).toEqual(["minimum rating", "minimum size", "collection id"]);
    for (const filters of [{ tagInverted: true }, { search: 'x" tag:other' }, { tags: ["a", "b"], tagCombine: "OR" },
      { fileType: "zip" }, { searchTokens: [{ t: "op", op: "OR" }] }, { search: "x", searchIncludeNotes: false }]) {
      expect(translateSearch(JSON.stringify({ filters })).query).toBeNull();
    }
    expect(translateSearch("broken").query).toBeNull();
  });

  it("uses only balances and service records from the 1.0 desktop and server shape", () => {
    const workshop = readJson(JSON.stringify({ version: "1.0", parts: [{ name: "Insert", quantity: 16, unit: "pcs" }],
      printers: [{ nickname: "Test printer", web_url: "https://private.invalid", notes: "secret",
        maintenanceLogs: [{ maintenance_type: "service", performed_at: "2026-12-02", title: "Replace belt" }],
        maintenanceReminders: [{ title: "Inspect belt", due_date: "2027-02-01", interval_days: 0 }] }],
      models: [{ filePath: "a.stl", printEvents: [{ outcome: "printed", parts: [{ name: "Insert", quantity: 4 }],
        filaments: [{ name: "secret" }] }] }], slicers: [{ path: "secret" }] })).workshop;
    expect(workshop.items).toMatchObject([
      { kind: "part", quantity: 16 }, { kind: "service", printer: "Test printer", name: "Replace belt" },
      { kind: "reminder", date: "2027-02-01", intervalDays: 0 },
    ]);
    expect(JSON.stringify(workshop)).not.toMatch(/private|secret/);
  });

  it("preserves zero and unknown grams, separates manual membership and ignores connection secrets", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    try {
      db.run(`
        CREATE TABLE models(id,filePath,size,deleted_at,designer,source,notes,parentModel,license,rating,
          favorite,print_status,print_count,last_printed_at);
        CREATE TABLE tags(id,name); CREATE TABLE model_tags(model_id,tag_id);
        CREATE TABLE collections(id,name); CREATE TABLE collection_models(model_id,collection_id);
        INSERT INTO collections VALUES(1,'Manual');
        CREATE TABLE print_events(id,model_id,printed_at,outcome,quantity,notes);
        CREATE TABLE saved_searches(name,state_json);
        INSERT INTO saved_searches VALUES('Gear','{"search":"gear"}'),('Bad','{"filters":{"favorite":"yes"}}');
        CREATE TABLE filaments(name,vendor,material,color_hex,remaining_weight_g,price_per_kg,low_stock_g,spoolman_id);
        INSERT INTO filaments VALUES('Red','Maker','PLA','ff0000',0,25,80,1),('Blue',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
        CREATE TABLE printers(id,nickname,web_url,prusa_password);
        INSERT INTO printers VALUES(1,'Test','private','secret');
        CREATE TABLE printer_maintenance_logs(printer_id,maintenance_type,title,description,performed_at);
        INSERT INTO printer_maintenance_logs VALUES(1,'service','Clean',NULL,'2026-12-01');
      `);
      const out = readBackup(db).workshop;
      expect(out.items).toMatchObject([{ kind: "search", query: '"gear"' },
        { kind: "spool", remainingGrams: 0, pricePerKg: 25, spoolmanId: 1 },
        { kind: "spool", remainingGrams: null }, { kind: "service", printer: "Test" }]);
      expect(out.warnings).toEqual(["Bad · Unsupported rules: favorite"]);
      expect(JSON.stringify(out)).not.toMatch(/private|secret|Manual/);
    } finally { db.close(); }
  });
});
