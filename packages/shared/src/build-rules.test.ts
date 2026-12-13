import { expect, it } from "vitest";
import { BuildPlanSchema, type Condition } from "./build-guide.js";
import { planChanges, resolvePlan } from "./build-rules.js";

const ids = Array.from({ length: 8 }, () => crypto.randomUUID());
const [use, size, shared, seal, step, first, second, extra] = ids as string[];
const when = (answer: string): Condition => ({ question: use!, operator: "is", answer });
function plan() {
  return BuildPlanSchema.parse({ name: "Outdoor", baseline: 0, decisions: [
    { id: use, name: "Location", kind: "one", options: ["Field", "Home"], answers: ["Field"] },
    { id: size, name: "Diameter", kind: "measure", unit: "mm", options: [], answers: ["52.3"] },
  ], requirements: [
    { id: shared, kind: "hardware", name: "Bolt", quantity: 2, when: [when("Field"), when("Home")], any: true,
      amounts: [{ when: when("Home"), quantity: 4 }] },
    { id: seal, name: "Seal", kind: "supply", when: [when("Field")], excludes: [first] },
    { id: step, name: "Weatherproof", kind: "step", when: [when("Field")], prerequisites: [seal] },
    { id: first, name: "Frame", revision: "v1", kind: "part" },
    { id: second, name: "Frame", revision: "v2", kind: "part", when: [when("Home")] },
    { id: extra, name: "Ring", kind: "part", quantity: 2, when: [{ question: size, operator: "rounds to", answer: "52" }] },
  ] });
}

it("previews changed quantities, conflicts and dependent steps and restores previous choices", () => {
  const a = plan();
  const b = plan();
  b.decisions[0]!.answers = ["Home"];
  const field = resolvePlan(a, []);
  const home = resolvePlan(b, []);
  expect(field.get(first!)?.issues).toContain("Conflicts with Seal");
  expect(field.get(shared!)?.quantity).toBe(2);
  expect(field.get(step!)?.issues).toContain("Needs Seal");
  expect(home.get(shared!)?.quantity).toBe(4);
  expect(home.get(step!)?.applies).toBe("no");
  expect(home.get(first!)?.issues).not.toContain("Conflicts with Seal");
  expect(home.get(second!)?.applies).toBe("yes");
  expect(planChanges(a, b, []).join(" ")).toContain("Bolt · × 2 → × 4");
  expect(planChanges(a, b, []).join(" ")).not.toContain("Ring");
  b.decisions[0]!.answers = ["Field"];
  expect(resolvePlan(b, [])).toEqual(field);
});

it("only rounds a measurement for an explicit rule and keeps unanswered choices unresolved", () => {
  const a = plan();
  expect(resolvePlan(a, []).get(extra!)).toMatchObject({ quantity: 2, applies: "yes" });
  a.requirements.at(-1)!.when[0]!.operator = "is";
  expect(resolvePlan(a, []).get(extra!)?.applies).toBe("no");
  a.decisions[0]!.answers = [];
  expect(resolvePlan(a, []).get(step!)?.applies).toBe("unknown");
});

it("flags loops and missing dependencies without recursion through the same node", () => {
  const a = plan();
  a.decisions[0]!.when = [when("Home")];
  a.requirements[3]!.prerequisites = [first!, crypto.randomUUID()];
  const result = resolvePlan(a, []);
  expect(result.get(use!)?.issues).toContain("Circular dependency");
  expect(result.get(first!)?.issues).toEqual(expect.arrayContaining(["Missing prerequisite", "Circular dependency"]));
});

it("compares measurements numerically and rejects an invalid comparison", () => {
  const a = plan();
  a.decisions[1]!.answers = ["52.0"];
  const rule = a.requirements.at(-1)!.when[0]!;
  rule.operator = "is";
  expect(resolvePlan(a, []).get(extra!)?.applies).toBe("yes");
  rule.operator = "is not";
  expect(resolvePlan(a, []).get(extra!)?.applies).toBe("no");
  rule.answer = "unknown";
  expect(resolvePlan(a, []).get(extra!)?.applies).toBe("unknown");
});
