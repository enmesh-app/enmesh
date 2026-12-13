import { currentSources, evidenceId, type Condition, type Decision, type Requirement } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Choice, field, type Editor } from "./fields.js";

export const pairs = (values: string[]): [string, string][] => values.map(v => [v, v]);
export const toggle = (values: string[], value: string) => values.includes(value) ?
  values.filter(v => v !== value) : [...values, value];

function Predicate({ rule, questions, change }: {
  rule: Condition; questions: Decision[]; change: (value: Condition) => void;
}) {
  const selected = questions.find(q => q.id === rule.question);
  return <>
    <Choice label="Question" value={rule.question} options={questions.map(q => [q.id, q.name])}
      onChange={question => change({ question, operator: "is", answer: "" })} />
    <Choice label="Comparison" value={rule.operator} options={pairs(selected?.kind === "measure" ?
      ["is", "is not", "at least", "at most", "rounds to"] : ["is", "is not"])}
      onChange={operator => change({ ...rule, operator: operator as Condition["operator"] })} />
    {selected?.kind === "measure" ?
      <label>Value ({selected.unit})<input className={field} type="number" step="any" required value={rule.answer}
        onChange={e => change({ ...rule, answer: e.target.value })} /></label> :
      <Choice label="Answer" empty="Choose an answer" value={rule.answer} options={pairs(selected?.options ?? [])}
        onChange={answer => change({ ...rule, answer })} />}
  </>;
}

export function RuleEditor<T extends Decision | Requirement>({ editor, item, set }: {
  editor: Editor; item: T; set: (next: T) => void;
}) {
  const questions = editor.plan.decisions.filter(q => q.id !== item.id);
  const entries = currentSources(editor.data.records).flatMap(s => s.entries)
    .filter(e => e.item.kind !== "reply" || !e.item.reviewContext);
  const others = editor.plan.requirements.filter(r => r.id !== item.id);
  const first: Condition = { question: questions[0]?.id ?? "", answer: "", operator: "is" };
  return <>
    <label className="flex items-center gap-2"><input type="checkbox" checked={item.optional}
      onChange={e => set({ ...item, optional: e.target.checked })} />Optional</label>
    <Choice label="Evidence" empty="Personal addition" value={item.evidence}
      options={entries.map(e => [evidenceId(e), e.section + " · " + e.item.text.slice(0, 135)])}
      onChange={v => set({ ...item, evidence: v || undefined })} />
    <label>Reason or instructions<textarea className={field} value={item.reason} maxLength={4000}
      onChange={e => set({ ...item, reason: e.target.value })} /></label>
    {(questions.length > 0 || item.when.length > 0) && <div className="grid gap-2 border-t border-border pt-2">
      {item.when.length > 1 && <Choice label="Apply when" options={[["all","All conditions match"],["any","Any condition matches"]]}
        value={item.any ? "any" : "all"} onChange={v => set({ ...item, any: v === "any" })} />}
      {item.when.map((rule, i) => <div className="grid gap-2 rounded-md bg-muted/50 p-2 sm:grid-cols-3" key={i}>
        <Predicate rule={rule} questions={questions} change={value => set({ ...item, when: item.when.map((r, j) => j === i ? value : r) })} />
        <Button size="sm" variant="ghost" onClick={() => set({ ...item, when: item.when.filter((_, j) => j !== i) })}>Remove condition</Button>
      </div>)}
      {questions.length > 0 && <Button variant="outline" size="sm" onClick={() => set({ ...item, when: [...item.when, first] })}>Add condition</Button>}
    </div>}
    {"amounts" in item && item.kind !== "step" && <>
      {item.amounts.map(({ when, quantity }, i) => {
        const update = (rule: Condition, count: number) => set({ ...item,
          amounts: item.amounts.map((r, j) => j === i ? { when: rule, quantity: count } : r) });
        return <div key={i} className="grid gap-2 rounded-md bg-muted/50 p-2 sm:grid-cols-3">
          <Predicate rule={when} questions={questions} change={rule => update(rule, quantity)} />
          <label>Use quantity<input type="number" min="1" max="10000" required className={field} value={quantity || ""}
            onChange={e => update(when, Number(e.target.value))} /></label>
          <Button variant="ghost" size="sm" onClick={() => set({ ...item, amounts: item.amounts.filter((_, j) => i !== j) })}>Remove quantity rule</Button>
        </div>;
      })}
      {!!questions.length && <Button variant="outline" size="sm" onClick={() =>
        set({ ...item, amounts: [...item.amounts, { when: first, quantity: 1 }] })}>Vary quantity by answer</Button>}
    </>}
    {"prerequisites" in item && others.length > 0 && (["prerequisites", "excludes"] as const).map(key =>
      <details key={key}>
        <summary className="cursor-pointer">{key === "prerequisites" ? "Requires" : "Conflicts with"} · {item[key].length}</summary>
        {others.map(other => <label key={other.id} className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={item[key].includes(other.id)}
            onChange={() => set({ ...item, [key]: toggle(item[key], other.id) })} />
          {other.name} {other.variant} {other.revision}
        </label>)}
      </details>)}
  </>;
}
