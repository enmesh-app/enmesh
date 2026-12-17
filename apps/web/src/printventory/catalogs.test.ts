// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readCsv, suggestColumns, type Mapping } from "./csv.js";
import { mappedPaths, review } from "./match.js";
import { readJson } from "./reader.js";

// Exports from isolated PrintStash 0.17.1, Manyfold 0.154.4 and rclone 1.76.1.
// Removed timestamps and empty analysis fields. Replaced the Manyfold host.
const fixture = (name: string) => readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
const stash = fixture("printstash-v2.json");
const packageJson = fixture("manyfold.json");
const csv = fixture("folder.csv");
const target = {
  id: "hub", path: "Drive/Parts/gear.stl", member: null, imported: false, size: 2589284,
  sha256: "0b35ba4a85796cd8a5ee20d6100a777236ca8e175e20b19b972b343155fae527",
};

describe("catalog imports", () => {
  it("matches PrintStash by unique content, keeps file revisions and reports omitted fields", () => {
    const { format, models, skippedFields } = readJson(stash);
    expect(format).toBe("printstash");
    expect(models).toHaveLength(2);
    expect(models[1]!.record).toMatchObject({
      parentModel: "Drive gear", collections: ["bench"], tags: ["drive", "gear"],
      sourceFile: { modelId: "1", fileId: "2", revision: "Rev B", version: "2", revisionStatus: "needs_test" },
    });
    expect(skippedFields).toContain("metadata");
    expect(skippedFields).toContain("is_recommended");
    const paths = mappedPaths(models, "");
    expect(review(models, paths, [target])[0]?.match).toEqual(target);
    expect(review(models, paths, [{ ...target, size: 1 }])[0]?.reason).toBe("Size changed");
    expect(review(models, paths, [target, { ...target, id: "copy" }])[0]?.reason).toBe("Ambiguous hash");
    expect(review([models[0]!, models[0]!], [], [target]).every(r => !r.match)).toBe(true);
    expect(review(models, paths, [{ ...target, path: "gear.stl", sha256: null }])[0]?.reason).toBe("No match");
  });

  it("never falls back to a filename for a missing hash or incomplete export", () => {
    const data = JSON.parse(stash);
    delete data.models[0].files[0].sha256;
    expect(readJson(JSON.stringify(data))).toMatchObject({ skippedRows: 1, models: [{ filePath: "slice.gcode" }] });
    data.counts.files = 9;
    expect(() => readJson(JSON.stringify(data))).toThrow();
    expect(() => readJson(stash.replace('"export_version": 2', '"export_version": 3'))).toThrow();
  });

  it("anchors Manyfold paths inside the chosen folder and preserves unverified attribution", () => {
    const { models, skippedFields } = readJson(packageJson);
    expect(models[0]!.record).toMatchObject({
      license: "CC-BY-4.0", designer: "Sample Maker", tags: ["wheel", "bench"],
      sourceFile: { format: "manyfold", path: "Parts/gear.stl" },
    });
    expect(skippedFields).toContain("presupported");
    expect(JSON.stringify(models)).not.toContain("example.org");
    expect(review(models, mappedPaths(models, "Drive"), [target])[0]?.match).toEqual(target);
    expect(review(models, mappedPaths(models, ""), [target])[0]?.reason).toBe("No match");
    expect(mappedPaths(models, "../Drive")).toEqual([undefined]);
    expect(mappedPaths(models, "/")).toEqual([undefined]);
    expect(readJson(packageJson.replace("Parts/gear.stl", "../gear.stl")).skippedRows).toBe(1);
    expect(() => readJson(packageJson.replace("0.0/datapackage", "9.9/datapackage"))).toThrow();
  });

  it("reads a headerless folder listing, quoted commas and verified sizes and hashes", () => {
    const mapping: Mapping = { header: false, columns: { path: 0, size: 1, sha256: 2 } };
    const result = readCsv(csv, mapping);
    if ("sample" in result) throw Error("Expected mapped rows");
    expect(result.models).toHaveLength(3);
    expect(result.models.map(m => m.filePath)).toContain("Bin/Pin, left.stl");
    const paths = mappedPaths(result.models, "");
    expect(review(result.models, paths, [target]).filter(r => r.match)).toHaveLength(1);
    const changed = { ...target, sha256: "a".repeat(64) };
    expect(review(result.models, paths, [changed]).some(r => r.reason === "Hash mismatch")).toBe(true);
    expect(() => readCsv(csv, { ...mapping, columns: { path: 0, size: 0 } })).toThrow();
    expect(() => readCsv('file,notes\n"bad', mapping)).toThrow();
  });

  it("keeps duplicate CSV headers positional and imports only the chosen column", () => {
    const text = "Path,Notes,Notes\ngear.stl,private,approved";
    const sample = readCsv(text);
    if (!("sample" in sample)) throw Error("Expected a sample");
    expect(sample.sample.first).toEqual(["Path", "Notes", "Notes"]);
    const mapping = suggestColumns(sample.sample.first);
    expect(mapping.columns).toEqual({ path: 0 });
    mapping.columns.notes = 2;
    const catalog = readCsv(text, mapping);
    expect(catalog).toMatchObject({ skippedFields: ["Notes"], models: [{ record: { notes: "approved" } }] });
    expect(JSON.stringify(catalog)).not.toContain("private");
  });

  it("retains separate rights evidence, strips private links and excludes unmapped CSV values", () => {
    const text = 'Path,Revision,SPDX,Rights holder,Usage rights,Notes,Source URL,Internal\r\n'
      + 'a.stl,V3,MIT,Sample,licensed,"Line 1\nLine 2",https://example.org/model?token=secret,secret\r\n'
      + '../x.stl,a,b,c,d,e,f,g\r\n';
    const sample = readCsv(text);
    if (!("sample" in sample)) throw Error("Expected a sample");
    const data = readCsv(text, suggestColumns(sample.sample.first));
    expect(data).toMatchObject({ skippedRows: 1, skippedFields: ["Internal"], models: [{
      record: { source: "https://example.org/model", notes: "Line 1\nLine 2",
        sourceFile: { path: "a.stl", revision: "V3", licenseSpdx: "MIT", rightsHolder: "Sample", usageRights: "licensed" } },
    }] });
    expect(JSON.stringify(data)).not.toContain("secret");
    expect(readCsv(text.replace("https://example.org", "https://user:secret@example.org"),
      suggestColumns(sample.sample.first))).toMatchObject({ skippedFields: ["Internal", "Invalid source link"] });
    expect(suggestColumns(["Path", "Filename"]).columns.path).toBeUndefined();
  });
});
