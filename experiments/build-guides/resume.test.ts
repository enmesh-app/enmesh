import { expect, it } from "vitest";
import { resume, type Entry, type Plan } from "./resume.js";

const plates = Array.from({ length: 20 }, (_, i) => `plate-${i + 1}`);
const build = "desk";
const entries: Entry[] = Array.from({ length: 15 }, (_, i) => ({
  build, seq: i + 1, kind: "choice", key: `option-${i}`, value: `part-${i}`, why: `note-${i}`,
}));
for (const plate of plates.slice(0, 10)) {
  entries.push({ build, seq: entries.length + 1, kind: "start", plate, attempt: `first-${plate}` });
  if (plate !== "plate-10") entries.push({
    build, seq: entries.length + 1, kind: "outcome", result: "accepted", attempt: `first-${plate}`, note: "Bin C",
  });
}
const plan: Plan = { build, plates, through: entries.length };
const outcome: Entry = {
  build, seq: plan.through + 1, kind: "outcome", attempt: "first-plate-10", result: "accepted", note: "Bin D",
};

function shuffled(rows: Entry[], seed: number) {
  const copy = rows.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

it("recovers the same next action and all choices across 1,000 delivery orders", () => {
  const result = resume(plan, entries);
  expect([...result.accepted.keys()]).toEqual(plates.slice(0, 9));
  expect(result.last).toBe("plate-9");
  expect(result.accepted.get(result.last!)).toBe("Bin C");
  expect([...result.pending]).toEqual([["first-plate-10", "plate-10"]]);
  expect(result.action).toEqual({ kind: "inspect", attempts: ["first-plate-10"] });
  expect(result.decisions.size).toBe(15);
  expect(result.decisions.get("option-14")).toEqual({ value: "part-14", why: "note-14" });
  const noisy = [...entries, ...entries, { ...outcome, build: "garage" }];
  for (let seed = 1; seed <= 1000; seed++) expect(resume(plan, shuffled(noisy, seed))).toEqual(result);
});

it("distinguishes a failed attempt from a completed plate and a retry", () => {
  const failed: Entry = { ...outcome, result: "failed", note: "Warped" };
  const retry: Entry = { build, seq: failed.seq + 1, kind: "start", plate: "plate-10", attempt: "retry" };
  const accept: Entry = { ...outcome, seq: retry.seq + 1, attempt: "retry" };
  const after = (...extra: Entry[]) => resume({ ...plan, through: plan.through + extra.length }, [...entries, ...extra]);
  expect(after(failed).action).toEqual({ kind: "review-plate", plate: "plate-10" });
  expect(after(failed, retry).action).toEqual({ kind: "inspect", attempts: ["retry"] });
  expect(after(failed, retry, accept).action).toEqual({ kind: "review-plate", plate: "plate-11" });
  expect(after(outcome, retry).accepted.size).toBe(10);
  expect(after(outcome, retry, accept).accepted.size).toBe(10);
  expect(() => after(failed, retry, { ...accept, attempt: failed.attempt })).toThrow("closed attempt");
});

it("refuses to recommend a next plate from missing or contradictory records", () => {
  for (const entry of entries) {
    expect(() => resume(plan, entries.filter(e => e !== entry))).toThrow("Incomplete history");
  }
  expect(() => resume(plan, [...entries, { ...outcome, seq: plan.through }])).toThrow("Conflicting history");
});
