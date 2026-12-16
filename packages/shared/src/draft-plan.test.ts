import { describe, expect, it } from "vitest";
import { BuildPlanSchema, SaveBuildSchema } from "./build-guide.js";
import { applySuggestions, draftPlan } from "./draft-plan.js";
import { countedPlan } from "./attempts.js";
import { hardwareNeeds } from "./hardware.js";
import { reviewSources } from "./source-changes.js";
import type { GuideData, SourceRecord } from "./guide-source.js";

const url = "https://www.printables.com/model/123-kit";
const capturedAt = "2026-12-01T00:00:00Z";
const id = (n: number) => "abbc7fb6-de59-4112-9428-" + String(n).padStart(12, "0");
let next = 100;
const allocate = () => id(++next);
const base = BuildPlanSchema.parse({ name: "Desk", baseline: 3 });
const local = (...names: string[]): GuideData => ({
  files: names.map((filename, i) => ({ id: id(i), filename, path: null, format: filename.split(".").pop()!, sha256: "hash" + i })),
  records: [],
});
const assembly: GuideData = {
  ...local("Arm_v1.stl", "Arm_v2.stl", "Arm_v2.step", "Foot.stl"),
  records: [
    { version: 1, capturedAt, source: { url, section: "description", coverage: "complete", items: [
      { id: "a", kind: "number", text: "Print 2 Foot.stl" },
      { id: "b", kind: "bullet", text: "4x M3×8 screws" },
      { id: "c", kind: "paragraph", text: "Step 2: Attach the arm." },
      { id: "d", kind: "paragraph", text: "Slide on the base." },
    ] } },
    { version: 2, capturedAt, source: { url, section: "replies", coverage: "partial", items: [
      { id: "r", kind: "reply", text: "Use 6 M3x8 screws.", reviewContext: false },
      { id: "q", kind: "reply", text: "Yes.", question: "Use 9 bearings?", reviewContext: true },
      { id: "s", kind: "reply", text: "Use 2 washers.", reviewContext: false },
    ] } },
    { version: 3, capturedAt, source: { url, section: "files", coverage: "partial", items: [
      { id: "l", kind: "file", text: "Arm_v1.stl" },
      { id: "m", kind: "file", text: "Lid.stl" },
    ] } },
  ],
};

describe("local plan proposals", () => {
  it("keeps versions, formats and a listed-only file distinct, without writes or inferred compatibility", () => {
    const before = structuredClone(assembly);
    const result = draftPlan(assembly, base);
    expect(draftPlan(assembly, base)).toEqual(result);
    expect(assembly).toEqual(before);
    expect(result.gaps).toEqual(["files", "replies"]);
    expect(result.context.map(e => e.item.text)).toEqual(["Yes."]);
    const parts = result.rows.filter(r => r.kind === "part");
    expect(parts.map(r => r.quantity)).toEqual([undefined, undefined, undefined, 2, undefined]);
    expect(parts.map(r => r.revision)).toEqual(["v1", "v2", "v2", undefined, undefined]);
    expect(parts[0]?.files[0]?.listing?.item.id).toBe("l");
    const choice = result.rows.find(r => r.kind === "choice")!;
    expect(choice.options).toEqual(["Arm_v1.stl", "Arm_v2.stl", "Arm_v2.step"]);
    const selected = applySuggestions(base, [choice, { ...parts[4]!, quantity: 1 }], allocate);
    expect(selected.decisions[0]?.answers).toEqual([]);
    expect(selected.requirements).toMatchObject([{ name: "Lid", evidence: "3:files:m", fileId: undefined }]);
    expect(base.requirements).toEqual([]);
  });

  it("retains conflicting citations, ignores questions and suggests only explicit counts and ordered steps", () => {
    const { rows } = draftPlan(assembly, base);
    const hardware = rows.filter(r => r.kind === "hardware");
    expect(hardware.map(r => r.quantity)).toEqual([undefined, 2]);
    expect(hardware[0]?.sources.map(e => e.item.id)).toEqual(["b", "r"]);
    expect(() => applySuggestions(base, hardware, allocate)).toThrow(/quantity/);
    expect(rows.filter(r => r.kind === "step").map(r => r.name)).toEqual(["Print 2 Foot.stl", "Attach the arm."]);
    const saved = applySuggestions(base, [hardware[1]!], allocate);
    expect(saved.requirements[0]?.evidence).toBe("2:replies:s");
  });

  it("does not turn ranges, dimensions, warnings or alternatives into requested counts", () => {
    const lines = ["Use 3 to 6 screws", "Use 2 or 4 bolts", "Use 8 mm magnets", "Use M3x8 screws.",
      "Do not use 4 nuts", "Use 4-8 pins", "Use 2.5 mm screws", "Use 10x5 mm magnets", "Use 4 screws?",
      "Use 4 extra nuts", "Use 2 M3 screws and 4 nuts", "Use 4 M3 screws if needed."];
    const { rows } = draftPlan({ files: [], records: [{ version: 1, capturedAt, source: {
      url, section: "description", coverage: "complete", items: lines.map((text, i) => ({ id: String(i), text, kind: "bullet" })),
    } }] }, base);
    expect(rows.every(row => row.quantity === undefined)).toBe(true);
    expect(rows.some(row => row.name === "M3x8 screws")).toBe(true);
  });

  it("shows contradictory warnings with the positive advice and distinguishes same-name revisions", () => {
    const data = local("Arm.stl", "Arm.stl");
    data.records.push({ version: 1, capturedAt, source: { url, section: "description", coverage: "complete", items: [
      { id: "a", kind: "bullet", text: "Do not use 4 M3 screws." },
      { id: "b", kind: "bullet", text: "Use 4 M3 screws." },
    ] } });
    const { rows } = draftPlan(data, base);
    expect(rows[0]?.options).toEqual(["Arm.stl · hash0", "Arm.stl · hash1"]);
    expect(rows[1]?.quantity).toBeUndefined();
    expect(rows[1]?.sources.map(e => e.item.id)).toEqual(["b", "a"]);
  });

  it("works with hundreds of local variants, missing instructions and ambiguous revisions", () => {
    const data = local(...Array.from({ length: 600 }, (_, i) => "Ring_" + (i + 1) + "mm.stl"),
      "plate.gcode.3mf", "notes.pdf", "Base_v1_v2.stl", "detail.png");
    const { rows } = draftPlan(data, base);
    expect(rows).toHaveLength(602);
    expect(rows[0]?.options).toHaveLength(600);
    expect(rows.at(-1)?.revision).toBeUndefined();
    expect(rows.every(r => r.quantity === undefined)).toBe(true);
    expect(applySuggestions(base, [], allocate)).toEqual(base);
    expect(draftPlan(local("clip.obj"), base).rows).toMatchObject([{ kind: "part", name: "clip" }]);
    expect(draftPlan(local("empty.txt"), base).rows).toEqual([]);
  });

  it("keeps duplicate paths and conflicting print instructions unresolved", () => {
    const data = { ...local("Foot.stl", "Foot.stl"), records: assembly.records.slice(0, 1) };
    data.files[0]!.path = "a/Foot.stl";
    data.files[1]!.path = "b/Foot.stl";
    expect(draftPlan(data, base).rows.filter(r => r.kind === "part").map(r => r.quantity)).toEqual([undefined, undefined]);
    const later: SourceRecord = { version: 2, capturedAt, source: { url, section: "replies", coverage: "partial",
      items: [{ kind: "reply", id: "print", text: "Print 4 Foot.stl.", reviewContext: false }] } };
    const result = draftPlan({ ...local("Foot.stl"), records: [...data.records, later] }, base);
    const foot = result.rows.find(row => row.kind === "part")!;
    expect(foot.quantity).toBeUndefined();
    expect(foot.sources).toHaveLength(2);
  });

  it("only appends new selections after source review and preserves saved edits, answers, holds and attempts", () => {
    const rows = draftPlan(assembly, base).rows.filter(r => r.kind === "choice" || r.quantity || r.kind === "step");
    const plan = applySuggestions(base, [...rows, ...rows], allocate);
    expect(plan.decisions).toHaveLength(1);
    expect(plan.requirements).toHaveLength(4);
    const foot = plan.requirements.find(r => r.kind === "part")!;
    foot.name = "My foot";
    foot.have = 1;
    plan.decisions[0]!.answers = ["Arm_v2.stl"];
    plan.requirements.find(r => r.kind === "step")!.status = "done";
    plan.matches.push({ evidence: "1:description:a", part: "Foot", revision: "v2" });
    const attempts = [{ status: "partial" as const, outputs: [{ part: foot.id, digest: "hash3", quantity: 2, name: "Foot" }],
      fileId: id(3), copies: 1, usable: [{ part: foot.id, quantity: 1 }] }];
    const previous = structuredClone(plan);
    expect(applySuggestions(plan, rows, allocate)).toEqual(previous);
    const later: SourceRecord = { version: 4, capturedAt, source: { url, section: "description", coverage: "partial", items: [
      { id: "c", kind: "number", text: "Attach the arm with care." },
      { id: "e", kind: "number", text: "Close the lid." },
    ] } };
    const data = { ...assembly, records: [...assembly.records, later] };
    const before = reviewSources(data, plan);
    expect(draftPlan(before.current, plan).rows.some(r => r.name === "Close the lid.")).toBe(false);
    plan.reviews = before.changes.map(change => ({ key: change.key, action: "accept" }));
    const current = reviewSources(data, plan).current;
    const additions = draftPlan(current, plan).rows.filter(r => r.kind === "step");
    expect(additions.map(row => row.name)).toEqual(["Close the lid."]);
    const next = applySuggestions(plan, additions, allocate);
    expect(SaveBuildSchema.safeParse({ id: id(33), revision: 6, plan: next }).success).toBe(true);
    expect({ ...next, requirements: next.requirements.slice(0, -1) }).toEqual(plan);
    expect(hardwareNeeds(next)).toEqual(hardwareNeeds(previous));
    expect(countedPlan(next, attempts).requirements.find(r => r.id === foot.id)?.have).toBe(2);
    expect(draftPlan(current, next).rows.every(r => r.kind !== "step")).toBe(true);
  });
});
