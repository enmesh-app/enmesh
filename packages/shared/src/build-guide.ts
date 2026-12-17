import { z } from "zod";
import { currentSources, type Evidence, type GuideData } from "./guide-source.js";

const label = z.string().trim().min(1).max(250).regex(/^[^\0]+$/u);
const note = z.string().trim().max(4000).regex(/^[^\0]*$/u);
const key = z.string().min(1).max(700).regex(/^[^\0]+$/u);
const count = z.int().min(1).max(10000);
const match = z.strictObject({ evidence: key, part: label, revision: label.optional() });
const condition = z.strictObject({
  question: z.uuid(), answer: label, operator: z.enum(["is", "is not", "at least", "at most", "rounds to"]),
});
const base = {
  id: z.uuid(), name: label, evidence: key.optional(), reason: note.default(""),
  // Preserve the suggestion identity when a maker edits the displayed name.
  proposalKey: key.optional(),
  when: z.array(condition).max(30).default([]), any: z.boolean().default(false),
};
const decision = z.strictObject({
  ...base, kind: z.enum(["one", "several", "measure"]), options: z.array(label).max(2000),
  answers: z.array(label).max(2000), unit: label.optional(), optional: z.boolean().default(false),
}).refine(q => q.kind === "measure" ? !!q.unit && q.answers.length <= 1 &&
  q.answers.every(a => Number.isFinite(Number(a))) : (q.kind === "several" || q.answers.length <= 1) &&
  q.options.length > 0 && q.answers.every(a => q.options.includes(a)));
const requirement = z.strictObject({
  ...base, kind: z.enum(["part", "hardware", "supply", "tool", "step"]),
  variant: label.optional(), revision: label.optional(), fileId: z.uuid().optional(), digest: label.optional(),
  quantity: count.default(1), have: z.int().min(0).max(10000).default(0),
  prerequisites: z.array(z.uuid()).max(200).default([]),
  excludes: z.array(z.uuid()).max(200).default([]),
  status: z.enum(["open", "done", "skip"]).default("open"),
  optional: z.boolean().default(false), location: note.default(""),
  completedAt: z.iso.datetime().optional(),
  amounts: z.array(z.strictObject({ when: condition, quantity: count })).max(100).default([]),
});
const feature = z.strictObject({
  name: label, mm: z.number().positive(), fileId: z.uuid().optional(), digest: label.optional(),
  method: z.enum(["manual", "viewer"]),
});
const comparison = z.strictObject({
  id: z.uuid(), first: feature, second: feature, tolerance: z.number().nonnegative().optional(), evidence: key.optional(),
}).refine(row => row.tolerance === undefined || !!row.evidence);
export type Feature = z.infer<typeof feature>;
const studioId = z.string().regex(/^[a-f0-9]{32}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const StudioReviewSchema = z.strictObject({
  format: z.literal("enmesh.studio.review.v1"),
  project: studioId, revision: studioId, job: studioId, sha256: digest, gcode: digest,
  name: label, variant: label.nullable(), profile: label,
  decision: z.enum(["reviewed", "revise"]), findings: z.int().nonnegative(),
});
export type StudioReview = z.infer<typeof StudioReviewSchema>;
const linkedReview = z.strictObject({
  part: label, review: StudioReviewSchema,
  // Older file imports have only a maker-entered part name.
  partId: z.uuid().optional(), manual: z.boolean().optional(),
});
export const BuildPlanSchema = z.strictObject({
  name: label,
  baseline: z.int().nonnegative(),
  studioReviews: z.array(linkedReview).max(250).optional(),
  measurements: z.array(comparison).max(200).default([]),
  reviews: z.array(z.strictObject({ key, action: z.enum(["accept", "skip"]) })).max(5000).default([]),
  matches: z.array(match).max(2000).default([]),
  decisions: z.array(decision).max(500).default([]),
  requirements: z.array(requirement).max(2000).default([]),
  next: note.default(""), notes: note.default(""),
}).refine(plan => {
  const ids = [...plan.decisions, ...plan.requirements].map(item => item.id);
  return new Set(ids).size === ids.length && new Set(plan.matches.map(m => m.evidence)).size === plan.matches.length;
});
export type BuildPlan = z.infer<typeof BuildPlanSchema>;
export type Decision = BuildPlan["decisions"][number];
export type Requirement = BuildPlan["requirements"][number];
export type Condition = z.infer<typeof condition>;
export type Build = { id: string; revision: number; plan: BuildPlan; updatedAt: string };
export const SaveBuildSchema = z.strictObject({ id: z.uuid(), revision: z.int().nonnegative(), plan: BuildPlanSchema });
export const CopyBuildSchema = z.strictObject({
  id: z.uuid(), sourceId: z.uuid(), sourceRevision: z.int().positive(), name: label,
  keepAnswers: z.array(z.uuid()).max(500), keepReasons: z.array(z.uuid()).max(2500),
}).refine(input => input.id.toLowerCase() !== input.sourceId.toLowerCase());
export type CopyBuild = z.infer<typeof CopyBuildSchema>;

// Row IDs are local to a named build. Retain them so every condition,
// prerequisite and exclusion still points at the same row in the copy.
export function copyBuildPlan(source: BuildPlan, input: Pick<CopyBuild, "name" | "keepAnswers" | "keepReasons">): BuildPlan {
  const answers = new Set(input.keepAnswers);
  const reasons = new Set(input.keepReasons);
  // The source baseline and review decisions reconstruct the cited passages.
  // Start with schema defaults for progress, personal notes and Studio approvals.
  return BuildPlanSchema.parse({
    name: input.name, baseline: source.baseline, reviews: source.reviews, matches: source.matches,
    measurements: source.measurements,
    decisions: source.decisions.map(row => ({
      ...row, answers: answers.has(row.id) ? row.answers : [], reason: reasons.has(row.id) ? row.reason : "",
    })),
    requirements: source.requirements.map(({ completedAt, ...row }) => ({
      ...row, status: "open", have: 0, location: "", reason: reasons.has(row.id) ? row.reason : "",
    })),
  });
}
export type ProjectData = GuideData & { builds: Build[]; attempts: import("./attempts.js").Attempt[] };
export const evidenceId = (entry: Evidence) => [entry.version, entry.section, entry.item.id].join(":");

// In prose a loose "v" can be the last letter of a month. Only accept
// embedded markers on an actual filename, and never pick one of two revisions.
function statedVersion(text: string) {
  const tokens = text.matchAll(/(?:(?<![\p{L}\p{N}])(?:v(?:ersion)?|rev(?:ision)?)[ ._-]?(\d+(?:\.\d+)*)(?![\p{L}\p{N}])|v(\d+(?:\.\d+)*)(?=\.(?:stl|3mf|f3d|obj|step|stp|glb|gltf|zip)\b))/giu);
  const versions = new Set([...tokens].map(token => token[1] ?? token[2]));
  if (versions.size === 1) return [...versions][0];
}
const versionToken = /(?:v(?:ersion)?|rev(?:ision)?)[ ._-]?(\d+(?:\.\d+)*)(?![a-z0-9])/i;
const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function fileLabel(filename: string) {
  const stem = filename.replace(/\.[a-z0-9]{1,10}$/i, "");
  const revision = versionToken.exec(stem);
  const part = stem.replace(versionToken, " ").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return { part: part || stem, revision: revision && "v" + revision[1] || undefined };
}

// Suggestions only. A matching stem is not proof of file identity or compatibility.
export function partSuggestions(data: GuideData) {
  const listed = currentSources(data.records).flatMap(section => section.entries)
    .filter(row => row.item.kind === "file").map(row => row.item.text);
  const rows = [...new Set([...listed, ...data.files.map(f => f.filename)])].map(filename =>
    ({ filename, ...fileLabel(filename) })).sort((a, b) => a.part.length - b.part.length || a.part.localeCompare(b.part));
  const groups: { part: string; revision?: string; names: string[] }[] = [];
  for (const row of rows) {
    const candidates = groups.filter(group => group.revision === row.revision &&
      (compact(group.part) === compact(row.part) ||
       (compact(group.part).length >= 6 && row.revision && row.part.toLowerCase().endsWith(" " + group.part.toLowerCase()))));
    if (candidates.length === 1) candidates[0]!.names.push(row.filename);
    else groups.push({ part: row.part, revision: row.revision, names: [row.filename] });
  }
  return groups;
}

const notice = /\b(warn(?:ing)?|caution|danger|important|avoid|never|do not|don't|must|instead|only|incorrect|issue|problem|broken|error|update[ds]?|change[ds]?|changelog|fix(?:ed|es)?|replace[ds]?|correction|revised|incompatible|errata)\b/i;
const dated = /\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b/;
const thanks = /^(?:many )?(?:thanks?(?: you)?|cheers|great|nice|awesome|glad you like it|you're welcome)(?: so much| a lot)?[\s.!🙂👍]*$/i;
export function corrections(data: GuideData, plan?: BuildPlan) {
  const parts = partSuggestions(data);
  const groups = new Map<string, ReturnType<typeof describe>[]>();
  function describe(entry: Evidence) {
    const text = entry.item.text;
    const explicit = statedVersion(text);
    const match = plan?.matches.find(m => m.evidence === evidenceId(entry));
    const names = new Set(parts.filter(p => compact(p.part).length >= 3 && compact(text).includes(compact(p.part))).map(p => p.part));
    const part = match?.part ?? (names.size === 1 ? [...names][0] : undefined);
    const revision = match ? match.revision : (explicit ? "v" + explicit : undefined);
    return { entry, match, part, revision, explicit, date: entry.item.date ?? dated.exec(text)?.[0] };
  }
  for (const { entries } of currentSources(data.records)) {
    let section = false;
    for (const entry of entries) {
      const { item } = entry;
      if (item.kind === "profile" || item.kind === "file" || item.kind === "folder") continue;
      if (item.kind === "heading") section = notice.test(item.text);
      if (item.kind === "reply") {
        if (thanks.test(item.text) || item.reviewContext) continue;
      } else if (!section && !item.date && !dated.test(item.text) && !notice.test(item.text)) continue;
      const row = describe(entry);
      const name = row.part || "Unassigned";
      const group = groups.get(name) ?? [];
      group.push(row);
      groups.set(name, group);
    }
  }
  return groups;
}
