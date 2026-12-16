import { z } from "zod";
import { StudioReviewSchema, type BuildPlan, type StudioReview } from "./build-guide.js";

export const StudioOfferSchema = z.strictObject({
  review: StudioReviewSchema, latest: z.string().regex(/^[a-f0-9]{32}$/), manual: z.boolean(),
});
export type StudioOffer = z.infer<typeof StudioOfferSchema>;

export const AcceptStudioReviewSchema = z.strictObject({
  orgId: z.uuid(), buildId: z.uuid(), revision: z.int().positive(), partId: z.uuid(), offer: StudioOfferSchema,
});
export type AcceptStudioReview = z.infer<typeof AcceptStudioReviewSchema>;

export function sameReview(a: StudioReview, b: StudioReview) {
  return (Object.keys(a) as (keyof StudioReview)[]).every(key => a[key] === b[key]);
}

const normalize = (name: string) => name.trim().toLowerCase();

// Resolve current names without rewriting history. File imports have only a name.
export function activeStudioReviews(plan: BuildPlan) {
  const names = new Map(plan.requirements.filter(r => r.kind === "part").map(r => [r.id, r.name]));
  return (plan.studioReviews ?? []).flatMap(entry => {
    if (!entry.partId) return [entry];
    const part = names.get(entry.partId);
    return part ? [{ ...entry, part }] : [];
  });
}

// Use the same comparison in the preview and again under the build lock.
// Never infer a match between a CAD source hash and a mesh export.
export function compareStudioReview(plan: BuildPlan, partId: string, offer: StudioOffer) {
  const parts = plan.requirements.filter(r => r.kind === "part");
  const part = parts.find(r => r.id === partId);
  const history = plan.studioReviews ?? [];
  const { review } = offer;
  if (!part) return { error: "The selected part is no longer in this build." };
  const matches = history.filter(entry => entry.partId ? entry.partId === part.id : normalize(entry.part) === normalize(part.name));
  const previous = matches.at(-1)?.review;
  if (parts.some(r => r.id !== part.id && normalize(r.name) === normalize(part.name))) {
    return { previous, error: "Several parts share this name. Give each part a unique name before linking." };
  }
  if (review.revision !== offer.latest) {
    return { previous, error: "Studio has a newer design revision. Review its slice before sending again." };
  }
  if (previous && sameReview(previous, review)) return { previous, duplicate: true };
  if (matches.some(({ review: old }) => old.project === review.project &&
    (old.job === review.job || (old.revision === review.revision && previous?.revision !== review.revision)))) {
    return { previous, error: "This review conflicts with newer work. Open the latest slice in Studio." };
  }
  if (history.length >= 250) return { previous, error: "This build has reached its limit of 250 reviews." };
  return { previous, part };
}
