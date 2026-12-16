import { expect, it, vi } from "vitest";
import { BuildPlanSchema, copyBuildPlan, type Build } from "./build-guide.js";
import { resumeBuild } from "./resume.js";
import type { Attempt } from "./attempts.js";

it("resumes at plate ten after a month with all fifteen choices and no device connection", () => {
  const fileId = crypto.randomUUID();
  const part = crypto.randomUUID();
  const date = "2026-11-13T00:00:00Z";
  const plan = BuildPlanSchema.parse({ name: "First", baseline: 0, next: "Look under the bench",
    decisions: Array.from({ length: 15 }, (_, i) => ({ name: "Choice " + i, id: crypto.randomUUID(),
      kind: "one", options: ["A","B"], answers: ["A"], reason: "Existing stock" })),
    requirements: [
      { id: part, name: "Tile", location: "Box 4", fileId, quantity: 40, kind: "part" },
      { id: crypto.randomUUID(), name: "Glue", kind: "supply" },
      { id: crypto.randomUUID(), name: "Mount", kind: "step", prerequisites: [part] },
    ] });
  const build: Build = { id: crypto.randomUUID(), revision: 1, plan, updatedAt: date };
  const data = { files: [{ id: fileId, filename: "Tile.stl", format: "stl", path: null, sha256: null }], records: [] };
  const attempts: Attempt[] = Array.from({ length: 20 }, (_, index) => ({
    buildId: build.id, id: crypto.randomUUID(), fileId, queueId: crypto.randomUUID(), number: 1,
    status: index < 9 ? "done" : index === 9 ? "printing" : "queued", plate: "Plate " + (index + 1),
    outputs: [{ part, quantity: 2, name: "Tile" }], usable: [], copies: 1,
    updatedAt: new Date(Date.parse(date) + index * 1000).toISOString(), createdAt: date,
  }));
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-13T00:00:00Z"));
    const resume = () => resumeBuild(structuredClone(build), data, attempts, 0);
    const result = resume();
    expect(result.next.label).toBe("Review the outcome of Plate 10");
    expect(result.last?.label).toBe("Plate 9");
    expect(result.confirmed).toBe(9);
    expect(result.plan.decisions).toHaveLength(15);
    expect(result.missing.map(m => [m.row.name, m.count])).toEqual([["Tile", 22], ["Glue", 1]]);
    const copy = copyBuildPlan(plan, { name: "Second", keepAnswers: plan.decisions.map(d => d.id), keepReasons: [] });
    copy.decisions[0]!.answers[0] = "B";
    const other = structuredClone({ ...build, id: crypto.randomUUID(), plan: copy });
    const fresh = resumeBuild(other, data, attempts, 0);
    expect(fresh.confirmed).toBe(0);
    expect(fresh.last).toBeFalsy();
    expect(fresh.missing[0]?.count).toBe(40);
    expect(fresh.plan.decisions[0]).toMatchObject({ answers: ["B"], reason: "" });
    expect(fresh.plan.decisions.slice(1).every(d => d.answers[0] === "A")).toBe(true);
    expect(resume()).toEqual(result);
    expect(plan.decisions[0]).toMatchObject({ answers: ["A"], reason: "Existing stock" });
    const tenth = attempts[9]!;
    tenth.status = "partial";
    tenth.usable = [{ part, quantity: 1 }];
    expect(resume().missing[0]?.count).toBe(21);
    expect(resume().missing[0]?.count).toBe(21);
    tenth.status = "done";
    expect(resume().missing[0]?.count).toBe(20);
    expect(resume().next.label).toBe("Review queued Plate 11");
    expect(build.plan.requirements[0]?.have).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("handles a skipped optional step, no plates, and a pending source change", () => {
  const plan = BuildPlanSchema.parse({ name: "Manual", baseline: 0, requirements: [
    { id: crypto.randomUUID(), name: "Polish", kind: "step", optional: true, status: "skip" },
    { id: crypto.randomUUID(), name: "Assemble", kind: "step" },
  ] });
  const build = { id: crypto.randomUUID(), revision: 1, plan, updatedAt: new Date().toISOString() };
  const data = { files: [], records: [] };
  expect(resumeBuild(build, data, [], 0).next.label).toBe("Continue with Assemble");
  expect(resumeBuild(build, data, [], 1).next.target).toBe("source-changes");
});
