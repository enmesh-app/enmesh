import { expect, it } from "vitest";
import { BuildPlanSchema, copyBuildPlan } from "./build-guide.js";

it("retains source references and rules but resets all build progress and unselected fields", () => {
  const choice = crypto.randomUUID(), part = crypto.randomUUID(), fileId = crypto.randomUUID();
  const condition = { question: choice, operator: "is", answer: "Wide" };
  const source = BuildPlanSchema.parse({
    name: "First", baseline: 3, notes: "Parts on my desk", next: "Check fit",
    matches: [{ evidence: "description", part: "Pin", revision: "v2" }],
    reviews: [{ key: "revision", action: "accept" }],
    measurements: [{ id: crypto.randomUUID(), evidence: "description", tolerance: 0.5,
      first: { name: "Pin", mm: 6, method: "viewer", fileId, digest: "saved" },
      second: { name: "Hole", mm: 6.3, method: "manual" } }],
    decisions: [{ id: choice, name: "Type", kind: "one", options: ["Wide", "Slim"], answers: ["Wide"], reason: "More space" }],
    requirements: [
      { id: part, name: "Pin", kind: "part", fileId, digest: "saved", revision: "v2", evidence: "description",
        proposalKey: "part:pin", have: 2, location: "Desk", reason: "In the left drawer", amounts: [{ when: condition, quantity: 3 }] },
      { id: crypto.randomUUID(), name: "Fit pin", kind: "step", prerequisites: [part], reason: "Press gently",
        status: "done", completedAt: "2026-11-01T00:00:00Z", when: [condition] },
      { id: crypto.randomUUID(), name: "Insert", kind: "part", excludes: [part], optional: true, status: "skip" },
    ],
  });
  const before = structuredClone(source);
  const copy = copyBuildPlan(source, { name: "Second", keepAnswers: [], keepReasons: [choice, source.requirements[1]!.id] });
  expect(copy).toEqual({ ...before, name: "Second", next: "", notes: "",
    decisions: [{ ...before.decisions[0], answers: [] }],
    requirements: [
      { ...before.requirements[0], have: 0, location: "", reason: "" },
      { ...before.requirements[1], status: "open", completedAt: undefined },
      { ...before.requirements[2], status: "open" },
    ] });
  expect(copy.requirements[1]).not.toHaveProperty("completedAt");
  copy.requirements[1]!.prerequisites.pop();
  copy.measurements[0]!.first.mm = 9;
  expect(source).toEqual(before);
});
