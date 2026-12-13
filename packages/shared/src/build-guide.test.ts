import { describe, expect, it } from "vitest";
import { BuildPlanSchema, corrections, evidenceId, partSuggestions } from "./build-guide.js";
import type { GuideData } from "./guide-source.js";

const url = "https://www.printables.com/model/123-mount";
const capturedAt = "2026-12-01T00:00:00Z";
const files = ["Front_panelV16.stl", "FrontPanelV16.3mf", "ATX_Front_Panel_v16.f3d",
  "ATX_Chassis_v13.stl", "ATX_Chassis_v13.3mf", "ATX_Chassis_v13.f3d"];
const project: GuideData = { files: [], records: [
  { version: 1, capturedAt, source: { url, section: "files", coverage: "complete", items: files.map(text =>
    ({ id: text, kind: "file", text })) } },
  { version: 2, capturedAt, source: { url, section: "description", coverage: "complete", items: [
    { id: "line", kind: "paragraph", text: "Update 10/25/21 - Moved latch." },
    { id: "line2", kind: "paragraph", text: "Warning: front panel v16 requires short screws." },
  ] } },
  { version: 3, capturedAt, source: { url, section: "replies", coverage: "partial", items: [
    { id: "r", kind: "reply", text: "Thanks!", reviewContext: false },
    { id: "s", kind: "reply", text: "Yes.", reviewContext: true, question: "Did that change?" },
    { id: "t", kind: "reply", text: "Use long screws on the front panel.", reviewContext: false },
  ] } },
] };

describe("build guide", () => {
  it("groups alternate formats as suggestions without requiring six parts", () => {
    const groups = partSuggestions(project);
    expect(groups.map(g => [g.part.toLowerCase(), g.revision, g.names.length]).sort()).toEqual([
      ["atx chassis", "v13", 3], ["front panel", "v16", 3],
    ]);
    const plan = BuildPlanSchema.parse({ name: "First", baseline: 3 });
    expect(plan.requirements).toEqual([]);
    expect(plan.decisions).toEqual([]);
    const all = [...corrections(project).values()].flat();
    expect(all).toHaveLength(3);
    expect(all.filter(r => r.part?.toLowerCase() === "front panel")).toHaveLength(2);
    const unknown = all.find(r => r.date === "10/25/21")!;
    expect(unknown.revision).toBeUndefined();
    plan.matches.push({ evidence: evidenceId(unknown.entry), part: "Chassis", revision: "v13" });
    expect(corrections(project, plan).get("Chassis")?.[0]?.revision).toBe("v13");
    plan.matches = [];
    expect(corrections(project, plan).get("Unassigned")?.[0]?.entry.item.text).toBe("Update 10/25/21 - Moved latch.");
  });
});

it("does not derive a version from a month name or choose between multiple versions", () => {
  const data = structuredClone(project);
  const statement = data.records[1]!.source.items[0]!;
  for (const text of ["Updated Nov 16, 2026 - use short screws.", "Updated Nov.16, 2026", "Warning: v2 replaces v1."]) {
    statement.text = text;
    expect(corrections(data).get("Unassigned")![0]!.revision).toBeUndefined();
  }
  statement.text = "Update: use Front_panelV16.stl";
  expect([...corrections(data).values()].flat().find(r => r.entry.item.id === "line")?.revision).toBe("v16");
});

it("keeps a manually cleared version unknown without hiding the designer's claim", () => {
  const entry = [...corrections(project).values()].flat().find(r => r.explicit === "16")!.entry;
  const plan = BuildPlanSchema.parse({ name: "Unknown", baseline: 3,
    matches: [{ evidence: evidenceId(entry), part: "Cover" }] });
  const row = corrections(project, plan).get("Cover")![0]!;
  expect(row.revision).toBeUndefined();
  expect(row.explicit).toBe("16");
});

it("rejects invalid Studio references and excludes executable artifact data", () => {
  const review = { format: "enmesh.studio.review.v1", project: "a".repeat(32), revision: "b".repeat(32),
    job: "c".repeat(32), sha256: "1".repeat(64), gcode: "2".repeat(64),
    variant: null, name: "Case", profile: "Example", decision: "reviewed", findings: 2 };
  const parse = (patch: object) => BuildPlanSchema.safeParse({
    name: "Kit", baseline: 0, studioReviews: [{ part: "Base", review: { ...review, ...patch } }],
  }).success;
  expect(parse({})).toBe(true);
  for (const patch of [{ revision: "" }, { sha256: "x".repeat(64) }, { decision: "printed" }, { url: "https://example.com" }]) {
    expect(parse(patch)).toBe(false);
  }
});
