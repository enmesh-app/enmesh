import { expect, it } from "vitest";
import { BuildPlanSchema } from "./build-guide.js";
import { allocateHardware, hardwareNeeds, withHardware } from "./hardware.js";
import { resumeBuild } from "./resume.js";

const id = () => crypto.randomUUID();

it("fills each stock line in request order and combines only shortages for the same stock", () => {
  const insert = { id: id(), name: "M3 inserts", onHand: 10, revision: 1 };
  const washer = { ...insert, id: id(), name: "M3 washers", onHand: 0 };
  const request = (stockId: string, requested: number) => ({ id: id(), stockId, modelSetId: id(), buildId: id(),
    requirementId: id(), project: "Bench", build: "Blue", item: "Hardware", requested });
  const rows = [request(insert.id, 8), request(washer.id, 3), request(insert.id, 6), request(insert.id, 7)];
  const result = allocateHardware([insert, washer], rows);
  expect(result).toMatchObject([
    { available: 0, reserved: 10, missing: 11, requests: [
      { reserved: 8, missing: 0 }, { reserved: 2, missing: 4 }, { reserved: 0, missing: 7 },
    ] },
    { available: 0, reserved: 0, missing: 3 },
  ]);
  expect(allocateHardware([{ ...insert, onHand: 25 }, washer], rows)[0]).toMatchObject({ available: 4, missing: 0 });
});

it("uses resolved hardware amounts and leaves skipped, inactive and unresolved choices alone", () => {
  const question = id(), requirement = id();
  const when = { question, operator: "is", answer: "Wide" };
  const plan = BuildPlanSchema.parse({ name: "Shelf", baseline: 0, decisions: [
    { id: question, name: "Size", kind: "one", options: ["Wide", "Narrow"], answers: [] },
  ], requirements: [
    { id: requirement, name: "Bolt", kind: "hardware", quantity: 2, have: 1, amounts: [{ when, quantity: 6 }] },
    { id: id(), kind: "hardware", name: "Skipped", optional: true, status: "skip" },
    { id: id(), kind: "hardware", name: "Unused", when: [{ ...when, answer: "Narrow" }] },
    { id: id(), kind: "part", name: "Printed" },
  ] });
  expect(hardwareNeeds(plan).size).toBe(0);
  plan.decisions[0]!.answers = ["Wide"];
  expect([...hardwareNeeds(plan)]).toEqual([[requirement, { item: "Bolt", requested: 5 }]]);
});

it("uses available reservations in resume and prerequisites without saving them as pieces set aside", () => {
  const requirementId = id(), step = id(), buildId = id();
  const plan = BuildPlanSchema.parse({ name: "Assembly", baseline: 0, requirements: [
    { id: requirementId, name: "Nut", kind: "hardware", quantity: 6, have: 1 },
    { id: step, name: "Attach", kind: "step", prerequisites: [requirementId] },
  ] });
  const resume = (reserved: number) => resumeBuild({ id: buildId, revision: 1, updatedAt: new Date().toISOString(),
    plan: withHardware(plan, [{ id: id(), stockId: id(), modelSetId: id(), buildId, requirementId,
      project: "A", build: "Assembly", item: "Nut", requested: 5, reserved, missing: 5 - reserved }]) },
    { records: [], files: [] }, [], 0);
  expect(resume(2).next.label).toBe("Get 3 × Nut");
  expect(resume(5).next.label).toBe("Continue with Attach");
  expect(plan.requirements[0]!.have).toBe(1);
});
