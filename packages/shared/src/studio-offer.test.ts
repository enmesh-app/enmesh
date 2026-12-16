import { expect, it } from "vitest";
import { BuildPlanSchema, type StudioReview } from "./build-guide.js";
import { activeStudioReviews, compareStudioReview } from "./studio-offer.js";

const part = { id: crypto.randomUUID(), name: "Case", kind: "part" };
const review: StudioReview = {
  format: "enmesh.studio.review.v1", project: "a".repeat(32), revision: "b".repeat(32), job: "c".repeat(32),
  sha256: "1".repeat(64), gcode: "2".repeat(64), name: "Case", variant: null, profile: "Test", decision: "reviewed", findings: 1,
};
const offer = { review, manual: false, latest: review.revision };
const plan = BuildPlanSchema.parse({ name: "Bench", baseline: 0, requirements: [part],
  studioReviews: [{ part: "CASE", review }] });

it("recognizes file imports by name, and direct reviews by part ID after a rename", () => {
  expect(compareStudioReview(plan, part.id, offer).duplicate).toBe(true);
  const renamed = BuildPlanSchema.parse({ ...plan, requirements: [{ ...part, name: "Left" }],
    studioReviews: [{ partId: part.id, part: part.name, review }] });
  expect(compareStudioReview(renamed, part.id, offer).duplicate).toBe(true);
  expect(compareStudioReview(renamed, part.id, { ...offer, latest: "f".repeat(32) }).error).toMatch(/newer/);
});

it("allows a different part to reuse a historical name after a rename or removal", () => {
  const replacement = { ...part, id: crypto.randomUUID() };
  const history = [{ partId: part.id, part: part.name, review }];
  const renamed = BuildPlanSchema.parse({ ...plan, studioReviews: history,
    requirements: [{ ...part, name: "Left" }, replacement] });
  const removed = BuildPlanSchema.parse({ ...renamed, requirements: [replacement] });
  for (const build of [renamed, removed]) {
    const comparison = compareStudioReview(build, replacement.id, offer);
    expect(comparison.part?.id).toBe(replacement.id);
    expect(comparison.previous).toBeUndefined();
  }
  expect(activeStudioReviews(renamed).map(row => row.part)).toEqual(["Left"]);
  expect(activeStudioReviews(removed)).toEqual([]);
  expect(renamed.studioReviews).toEqual(history);
  expect(removed.studioReviews).toEqual(history);
});

it("does not guess between two parts or restore an older slice after a new review", () => {
  const ambiguous = BuildPlanSchema.parse({ ...plan, requirements: [part, { ...part, name: "case", id: crypto.randomUUID() }] });
  expect(compareStudioReview(ambiguous, part.id, offer).error).toMatch(/unique/);
  const latest = { ...review, job: "e".repeat(32), revision: "f".repeat(32) };
  const linked = { ...plan, studioReviews: [...plan.studioReviews!, { part: part.name, review: latest }] };
  expect(compareStudioReview(linked, part.id, offer).error).toMatch(/newer/);
  expect(compareStudioReview(linked, part.id, { ...offer, review: { ...review, job: "7".repeat(32) } }).error).toMatch(/newer/);
});
