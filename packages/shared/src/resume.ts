import { countedPlan, type Attempt } from "./attempts.js";
import type { Build } from "./build-guide.js";
import { resolvePlan } from "./build-rules.js";
import type { GuideData } from "./guide-source.js";

export function resumeBuild(build: Build, data: GuideData, history: Attempt[], changes: number) {
  const attempts = history.filter(row => row.buildId === build.id)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const plan = countedPlan(build.plan, attempts);
  const states = resolvePlan(plan, data.files);
  const active = plan.requirements.filter(row => row.status !== "skip" && states.get(row.id)?.applies === "yes");
  const missing = active.flatMap(r => {
    const count = states.get(r.id)!.quantity - r.have;
    return r.kind !== "step" && count > 0 ? [{ row: r, count }] : [];
  });
  const unfinished = active.filter(r => r.kind === "step" && r.status !== "done");
  const milestones = [
    ...attempts.filter(row => row.status === "done" || row.status === "partial")
      .map(row => ({ label: row.plate + (row.status === "partial" ? " · partial" : ""), date: row.updatedAt })),
    ...active.filter(r => r.kind === "step" && r.status === "done" && r.completedAt)
      .map(r => ({ label: r.name, date: r.completedAt! })),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const unknown = attempts.filter(row => row.status === "printing" || row.status === "unknown");
  const queued = history.filter(row => row.buildId === build.id && row.status === "queued")
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const failed = attempts.filter(row => row.status === "failed");
  const blockers = [...plan.decisions, ...plan.requirements].filter(row => {
    const state = states.get(row.id)!;
    if (state.applies === "no" || ("status" in row && row.status === "skip")) return false;
    return state.applies === "unknown" || state.issues.some(issue => !issue.startsWith("Needs ") &&
      !(issue === "No available file" && "have" in row && row.have >= state.quantity)) ||
      ("answers" in row && !row.optional && !row.answers.length);
  });
  const ready = unfinished.find(row => !states.get(row.id)!.issues.length);
  const first = missing[0];
  const next = unknown.length ? { label: "Review the outcome of " + unknown[0]!.plate, target: "attempt-" + unknown[0]!.id } :
    changes ? { label: "Review source changes", target: "source-changes" } :
    blockers.length ? { label: "Review " + blockers[0]!.name, target: "workbench" } :
    ready ? { label: "Continue with " + ready.name, target: "workbench" } :
    queued.length ? { label: "Review queued " + queued[0]!.plate, target: "attempt-" + queued[0]!.id } :
    first ? { label: (first.row.kind === "part" ? "Plan " : "Get ") + first.count + " × " + first.row.name,
      target: first.row.kind === "part" ? "plate-history" : "workbench" } :
    unfinished.length ? { label: "Review prerequisites for " + unfinished[0]!.name, target: "workbench" } :
    { label: active.length ? "Review finished work" : "Add a part or step", target: "workbench" };
  return {
    plan, states, missing, blockers, unknown, failed, queued, next, last: milestones[0], activeStep: ready ?? unfinished[0],
    confirmed: attempts.filter(row => row.status === "done").length,
    lastActivity: attempts[0] && Date.parse(attempts[0].updatedAt) > Date.parse(build.updatedAt) ?
      attempts[0].updatedAt : build.updatedAt,
  };
}
