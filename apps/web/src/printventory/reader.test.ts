// @vitest-environment node
import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readBackup, readJson } from "./reader.js";
import { mappedPaths, review, suggestRoot } from "./match.js";

const event = { outcome: "printed", quantity: 2, notes: "Fits" };
function json(paths: string[]) {
  return readJson(JSON.stringify({ version: "1.0", settings: "secret", models: paths.map(filePath => ({
    filePath, source: "https://example.org/m?token=secret#secret", printEvents: [event, event],
    printer_url: "secret", favorite: 1, tags: ["gear"], deleted_at: "ignored", size: 0,
  })) })).models;
}

describe("Printventory local review", () => {
  it("ignores foreign source fields in a Printventory export", () => {
    const result = readJson(JSON.stringify({ version: "1.0", $schema: "extra", models: [
      { filePath: "/models/a.stl", sourceFile: { path: "x.stl", format: "csv" } },
    ] }));
    expect(result.format).toBe("json");
    expect(result.models[0]?.record.sourceFile).toBeUndefined();
  });

  it("reads ordinary backup tables, preserves history and excludes removed records", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    try {
      db.run(`
        CREATE TABLE models(id,filePath,size,deleted_at,designer,source,notes,parentModel,license,rating,
          favorite,print_status,print_count,last_printed_at);
        INSERT INTO models(id,filePath,size,notes) VALUES (1,'/models/a.stl',18,'Fit test');
        INSERT INTO models(id,filePath,deleted_at) VALUES (2,'/models/b.stl','2026-01-01');
        CREATE TABLE tags(id,name); INSERT INTO tags VALUES(1,'gear');
        CREATE TABLE model_tags(model_id,tag_id); INSERT INTO model_tags VALUES(1,1);
        CREATE TABLE collections(id,name); INSERT INTO collections VALUES(2,'Case');
        CREATE TABLE collection_models(model_id,collection_id); INSERT INTO collection_models VALUES(1,2);
        CREATE TABLE print_events(id,model_id,printed_at,outcome,quantity,notes);
        INSERT INTO print_events VALUES(1,1,'2026-01-03','printed',2,'Fits'),(2,1,'2026-01-02','failed',1,NULL);
        CREATE TABLE settings(token); INSERT INTO settings VALUES('secret');
      `);
      const { models } = readBackup(db);
      expect(models[0]?.record).toMatchObject({ notes: "Fit test", tags: ["gear"], collections: ["Case"],
        printEvents: [event, { outcome: "failed", quantity: 1 }] });
      expect(mappedPaths(models, "/models")).toEqual([{ path: "a.stl", member: null }, undefined]);
      expect(JSON.stringify(models)).not.toContain("secret");
      expect(() => db.run("DELETE FROM models")).toThrow();
    } finally { db.close(); }
  });

  it("keeps repeated attempts and drops settings, source credentials and unknown fields", () => {
    const models = json(["D:\\Models\\A\\base.stl", "D:\\Models\\B\\base.stl"]);
    expect(suggestRoot(models)).toBe("D:/Models");
    expect(mappedPaths(models, "D:\\Models\\").map(p => p?.path)).toEqual(["A/base.stl", "B/base.stl"]);
    expect(models[0]?.record.printEvents).toEqual([event, event]);
    expect(models[0]?.size).toBeUndefined();
    expect(JSON.stringify(models)).not.toContain("secret");
    expect(() => readJson('{"version":"2","models":[]}')).toThrow();
    expect(() => readJson('{"version":"1.0","models":[{}]}')).toThrow();
    expect(() => readJson("invalid")).toThrow();
  });

  it("rejects traversal, links, prefix collisions and ambiguous ZIP paths", () => {
    const models = json(["/m/../x", "/m/a.zip::../x", "https://example.org/x::y", "/m2/a", "/m/a.zip::b::c",
      "/m/a.zip::/absolute", "/m/a.zip::v1/x", "/m/a.zip::v2/x"]);
    const paths = mappedPaths(models, "/m");
    expect(paths.slice(0, 6).every(p => !p)).toBe(true);
    expect(paths.slice(6)).toEqual([{ path: "a.zip", member: "v1/x" }, { path: "a.zip", member: "v2/x" }]);
    const match = { ...paths[6]!, id: "a", size: 8, sha256: null, imported: false };
    const results = review(models, paths, [match]);
    expect(results[6]?.match).toEqual(match);
    expect(results[7]?.reason).toBe("No match");
    expect(review(models, paths, [match, match])[6]?.reason).toBe("Ambiguous path");
    expect(review(models, paths, [{ ...match, imported: true }])[6]?.reason).toBe("Already imported");
    models[6]!.size = 4;
    expect(review(models, paths, [match])[6]?.reason).toBe("Size changed");
  });
});
