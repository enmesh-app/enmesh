import type { BuildPlan, Condition, Decision, Requirement } from "./build-guide.js";
import type { GuideFile } from "./guide-source.js";

export type Applies = "yes" | "no" | "unknown";
export type RuleResult = { applies: Applies; issues: string[]; quantity: number };

function compare(rule: Condition, question: Decision): Applies {
  const { answers } = question;
  if (!answers.length) return "unknown";
  if (rule.operator === "is" || rule.operator === "is not") {
    if (question.kind === "measure") {
      const left = Number(answers[0]);
      const right = Number(rule.answer);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return "unknown";
      return (left === right) === (rule.operator === "is") ? "yes" : "no";
    }
    if (!question.options.includes(rule.answer)) return "unknown";
    return answers.includes(rule.answer) === (rule.operator === "is") ? "yes" : "no";
  }
  if (question.kind !== "measure" || !Number.isFinite(Number(rule.answer))) return "unknown";
  const value = Number(answers[0]);
  const limit = Number(rule.answer);
  const matches = rule.operator === "at least" ? value >= limit :
    rule.operator === "at most" ? value <= limit : Math.round(value) === limit;
  return matches ? "yes" : "no";
}

// Three states keep an unanswered question distinct from an excluded alternative.
export function resolvePlan(plan: BuildPlan, files: GuideFile[]) {
  const results = new Map<string, RuleResult>();
  const questions = new Map(plan.decisions.map(q => [q.id, q]));
  const requirements = new Map(plan.requirements.map(row => [row.id, row]));
  const visiting = new Set<string>();
  const evaluate = (item: Decision | Requirement): RuleResult => {
    const cached = results.get(item.id);
    if (cached) return cached;
    if (visiting.has(item.id)) return { applies: "unknown", issues: ["Circular dependency"], quantity: 0 };
    visiting.add(item.id);
    const issues = new Set<string>();
    const test = (rule: Condition): Applies => {
      const question = questions.get(rule.question);
      if (!question) { issues.add("Missing question"); return "unknown"; }
      const parent = evaluate(question);
      if (parent.applies === "no") return "no";
      if (parent.issues.includes("Circular dependency")) issues.add("Circular dependency");
      const applies = parent.applies === "unknown" ? "unknown" : compare(rule, question);
      if (applies === "unknown") issues.add("Review " + question.name);
      return applies;
    };
    const states = item.when.map(test);
    const applies: Applies = !states.length ? "yes" :
      item.any && states.includes("yes") ? "yes" : !item.any && states.includes("no") ? "no" :
      states.includes("unknown") ? "unknown" : item.any ? "no" : "yes";
    if (applies !== "unknown" && !issues.has("Circular dependency")) issues.clear();
    let quantity = 1;
    if ("answers" in item) {
      if (applies === "yes" && !item.optional && !item.answers.length) issues.add("Needs an answer");
    } else {
      quantity = item.quantity;
      if (applies === "yes") {
        const amounts = new Set(item.amounts.filter(row => test(row.when) === "yes").map(row => row.quantity));
        if (amounts.size > 1) issues.add("Conflicting quantities");
        else if (amounts.size === 1) quantity = [...amounts][0]!;
        if (item.kind === "part") {
          const file = files.find(row => row.id === item.fileId);
          if (!file) issues.add("No available file");
          else if (item.digest && item.digest !== file.sha256) issues.add("File content changed");
        }
        for (const id of item.prerequisites) {
          const dependency = requirements.get(id);
          if (!dependency) { issues.add("Missing prerequisite"); continue; }
          const parent = evaluate(dependency);
          if (parent.issues.includes("Circular dependency")) issues.add("Circular dependency");
          if (parent.applies !== "yes" || dependency.status === "skip" ||
              (dependency.kind === "step" ? dependency.status !== "done" : dependency.have < parent.quantity)) {
            issues.add("Needs " + dependency.name);
          }
        }
      }
    }
    visiting.delete(item.id);
    const result = { applies, quantity, issues: [...issues] };
    results.set(item.id, result);
    return result;
  };
  plan.decisions.forEach(evaluate);
  plan.requirements.forEach(evaluate);
  for (const item of plan.requirements) {
    const state = results.get(item.id)!;
    if (state.applies !== "yes" || item.status === "skip") continue;
    for (const id of item.excludes) {
      const other = requirements.get(id);
      if (!other) state.issues.push("Missing alternative");
      else if (other.status !== "skip" && results.get(id)?.applies === "yes") {
        state.issues.push("Conflicts with " + other.name);
        results.get(id)!.issues.push("Conflicts with " + item.name);
      }
    }
  }
  return results;
}

export function planChanges(plan: BuildPlan, draft: BuildPlan, files: GuideFile[]) {
  const before = resolvePlan(plan, files);
  const after = resolvePlan(draft, files);
  return [...draft.decisions, ...draft.requirements].flatMap(item => {
    const old = before.get(item.id);
    const next = after.get(item.id)!;
    if (!old || JSON.stringify(old) === JSON.stringify(next)) return [];
    const summary = (state: RuleResult) => state.applies === "yes" ?
      ("answers" in item || item.kind === "step" ? "applies" : "× " + state.quantity) :
      state.applies === "no" ? "inactive" : "unresolved";
    return [item.name + " · " + summary(old) + " → " + summary(next) +
      (next.issues.length ? " · " + next.issues.join(", ") : "")];
  });
}
