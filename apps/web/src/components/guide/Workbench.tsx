import { useState } from "react";
import { ReserveHardware, type Hardware } from "./Hardware.js";
import { withHardware, hardwareNeeds, type Build, countedPlan, type Attempt, currentSources, evidenceId, fileLabel, planChanges, resolvePlan,
  type Decision, type Requirement, type BuildPlan } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { card, field, type Editor } from "./fields.js";
import { toggle } from "./RuleEditor.js";
import { ItemEditor } from "./ItemEditor.js";
import { Citation } from "./Citation.js";

const base = () => ({ id: crypto.randomUUID(), name: "", reason: "", any: false, when: [], optional: false });
const requirement = (kind: Requirement["kind"]): Requirement => ({
  ...base(), kind, quantity: 1, have: 0, status: "open", location: "", amounts: [], excludes: [], prerequisites: [],
});
const question = (): Decision => ({ ...base(), kind: "one", options: [], answers: [] });

function Answer({ item, change, disabled }: {
  item: Decision; change: (q: Decision) => void; disabled: boolean;
}) {
  const [answers, setAnswers] = useState(item.answers);
  const [reason, setReason] = useState(item.reason);
  const [filter, setFilter] = useState("");
  return <form className="grid gap-2" onSubmit={e => {
    e.preventDefault();
    change({ ...item, answers, reason });
  }}>
    {item.kind === "measure" ?
      <label>Measurement ({item.unit})<input type="number" step="any" className={field} value={answers[0] ?? ""}
        onChange={e => setAnswers(e.target.value ? [e.target.value] : [])} /></label> :
      <>
        {item.options.length > 8 && <input type="search" className={field} aria-label="Filter alternatives"
          value={filter} onChange={e => setFilter(e.target.value)} />}
        <fieldset className="grid max-h-48 gap-1 overflow-y-auto" disabled={disabled}>
          <legend className="sr-only">{item.name}</legend>
          {item.options.filter(a => a.toLowerCase().includes(filter.toLowerCase())).map(a => (
            <label key={a} className="flex items-center gap-2">
              <input type={item.kind === "one" ? "radio" : "checkbox"} name={item.id}
                checked={answers.includes(a)} onChange={() => setAnswers(item.kind === "one" ? [a] : toggle(answers, a))} />{a}
            </label>
          ))}
        </fieldset>
      </>}
    <label>My reason<input className={field} maxLength={4000} value={reason} onChange={e => setReason(e.target.value)} /></label>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={disabled}>Review answer</Button>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => change({ ...item, answers: [], reason })}>Leave open</Button>
    </div>
  </form>;
}

export function Workbench({ editor, attempts, hardware, build, modelSetId }: {
  editor: Editor; attempts: Attempt[]; hardware: Hardware; build: Build; modelSetId: string;
}) {
  const { plan, data, disabled, save } = editor;
  const [editing, edit] = useState<Requirement | Decision>();
  const [answerDraft, setAnswerDraft] = useState<Decision>();
  const [preview, setPreview] = useState<BuildPlan>();
  const [inspect, setInspect] = useState(false);
  const [search, setSearch] = useState("");
  const needs = hardwareNeeds(plan);
  const counted = countedPlan(withHardware(plan, editor.held ?? []), attempts);
  const states = resolvePlan(counted, data.files);
  const entries = currentSources(data.records).flatMap(section => section.entries);
  const suggestions = new Map<string, Set<string>>();
  const suggest = (name: string, option: string) => {
    const alternatives = suggestions.get(name) ?? new Set();
    alternatives.add(option);
    suggestions.set(name, alternatives);
  };
  for (const { item } of entries) {
    if (item.kind !== "file") continue;
    if (item.folder) suggest(item.folder, item.text);
    const { part, revision } = fileLabel(item.text);
    if (revision) suggest(part, revision);
  }
  for (const file of data.files) {
    const { part, revision } = fileLabel(file.filename);
    if (revision) suggest(part, revision);
  }
  const candidates = [...suggestions].filter(([, values]) => values.size > 1);
  const all = [...plan.decisions, ...plan.requirements];
  const explain = (row: Decision | Requirement) => {
    const source = entries.find(entry => evidenceId(entry) === row.evidence);
    const links = plan.matches.filter(m => m.part === row.name || m.evidence === row.evidence ||
      ("prerequisites" in row && row.prerequisites.some(id => plan.requirements.find(r => r.id === id)?.name === m.part)));
    const result = states.get(row.id)!;
    return <>
      {row.reason && <p className="whitespace-pre-wrap">My note · {row.reason}</p>}
      {row.when.length > 0 && <p className="text-xs text-muted-foreground">Applies when {row.when.map(rule =>
        (plan.decisions.find(q => q.id === rule.question)?.name ?? "Missing question") + " " + rule.operator + " " + rule.answer
      ).join(row.any ? " or " : " and ")}</p>}
      {"prerequisites" in row && row.prerequisites.length > 0 &&
        <p className="text-xs">Requires · {row.prerequisites.map(id => all.find(r => r.id === id)?.name ?? "Missing item").join(", ")}</p>}
      {"excludes" in row && row.excludes.length > 0 &&
        <p className="text-xs">Excludes · {row.excludes.map(id => {
          const other = all.find(r => r.id === id);
          return other ? other.name + ("revision" in other ? " " + (other.revision ?? "") : "") : "Missing item";
        }).join(", ")}</p>}
      {"amounts" in row && row.amounts.map(({ when, quantity }, i) => <p key={i} className="text-xs">
        Use {quantity} when {plan.decisions.find(q => q.id === when.question)?.name ?? "Missing question"} {when.operator} {when.answer}
      </p>)}
      {source ? <div className="border-l-2 border-primary pl-2 text-xs">{source.item.text}<Citation entry={source} /></div> :
        <p className="text-xs text-muted-foreground">{row.evidence ? "Source needs review" :
          row.proposalKey ? "From the build plan · file names do not establish compatibility" : "Personal addition"}</p>}
      {links.map(m => <p className="text-xs" key={m.evidence}>Correction · {m.revision ?? "Unknown version"} · {
        entries.find(e => evidenceId(e) === m.evidence)?.item.text ?? "Review source"}</p>)}
      {result.applies !== "yes" && <p>{result.applies === "no" ? "Inactive · saved for later" : "Unresolved"}</p>}
      {result.issues.map((issue, i) => <p key={i} className="text-xs text-amber-700 dark:text-amber-300">{issue}</p>)}
    </>;
  };
  const visible = (item: Requirement | Decision) => inspect || states.get(item.id)?.applies !== "no";
  function update(row: Requirement) {
    save({ ...plan, requirements: plan.requirements.map(r => r.id === row.id ? row : r) });
  }
  if (preview) {
    const changes = planChanges(counted, countedPlan(withHardware(preview, editor.held ?? []), attempts), data.files);
    const inactive = [...preview.decisions, ...preview.requirements].filter(row => {
      const previous = all.find(old => old.id === row.id);
      return previous && "answers" in previous && "answers" in row && previous.answers.some(a => !row.answers.includes(a));
    });
    const changed = [...preview.decisions, ...preview.requirements].filter(row =>
      JSON.stringify(row) !== JSON.stringify(all.find(r => r.id === row.id)));
    return <section className={card}>
      <h3 className="font-semibold">Review changes</h3>
      {changed.map(r => <p key={r.id}>{r.name} · {"answers" in r ? r.answers.join(", ") || "Open" :
        [r.variant, r.revision, r.kind, "× " + r.quantity, data.files.find(f => f.id === r.fileId)?.filename].filter(Boolean).join(" · ")}</p>)}
      {inactive.map(row => {
        const original = plan.decisions.find(q => q.id === row.id)!;
        return <p key={row.id}>Replaces · {original.answers.join(", ")}</p>;
      })}
      {changes.map((change, i) => <p key={i}>{change}</p>)}
      <p className="text-xs text-muted-foreground">Hub keeps inactive answers and completed work. Review any conflicts before you continue.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled} onClick={() => save(preview)}>Apply changes</Button>
        <Button size="sm" variant="outline" onClick={() => setPreview(undefined)}>Back</Button>
      </div>
    </section>;
  }
  if (editing) return <ItemEditor editor={editor} initial={editing} submit={draft => {
    edit([...draft.decisions, ...draft.requirements].find(row => row.id === editing.id));
    setPreview(draft);
  }} close={() => edit(undefined)} />;
  return <section id="workbench" className="grid min-w-0 gap-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Workbench</h3>
      {!!all.length && <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={inspect} onChange={e => setInspect(e.target.checked)} />Show inactive alternatives
      </label>}
    </div>
    {!disabled && <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => edit(requirement("part"))}>Add item</Button>
      <Button size="sm" variant="outline" onClick={() => edit(requirement("step"))}>Add step</Button>
      <Button size="sm" variant="outline" onClick={() => edit(question())}>Add decision</Button>
    </div>}
    {!!candidates.length && <details>
      <summary className="cursor-pointer">Possible choices from files · {candidates.length}</summary>
      <p className="my-1 text-xs">Review the alternatives. A shared folder alone does not establish a requirement.</p>
      {candidates.map(([name, values]) => <div key={name} className="flex flex-wrap items-center justify-between gap-2 py-1">
        {name} · {values.size}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => edit({ ...question(), name: "Which " + name.slice(0, 238) + "?",
          options: [...values].filter(v => v.length <= 250) })}>Review choices</Button>
      </div>)}
    </details>}
    {plan.decisions.some(visible) && <details open>
      <summary className="cursor-pointer py-2 font-semibold">Decisions · {plan.decisions.length}</summary>
      <div className="grid gap-2">{plan.decisions.filter(visible).map(q => {
        const dependencies = all.filter(row => row.when.some(r => r.question === q.id) ||
          ("amounts" in row && row.amounts.some(a => a.when.question === q.id)));
        return <div className={card} key={q.id}>
          <h4 className="font-semibold">{q.name} · {q.answers.join(", ") || "Open"} {q.unit}</h4>
          {explain(q)}
          {!!dependencies.length && <p className="text-xs">Affects · {dependencies.map(d => d.name).join(", ")}</p>}
          {!disabled && <details open={answerDraft?.id === q.id}>
            <summary className="cursor-pointer text-primary">Choose or edit</summary>
            <Answer item={answerDraft?.id === q.id ? answerDraft : q} change={next => {
              setAnswerDraft(next);
              setPreview({ ...plan, decisions: plan.decisions.map(row => row.id === q.id ? next : row) });
            }} disabled={disabled} />
            <Button size="sm" variant="outline" className="mt-2" onClick={() => edit(q)}>Edit question</Button>
          </details>}
        </div>;
      })}</div>
    </details>}
    {!plan.requirements.some(r => r.kind === "step") &&
      <p className="text-xs text-muted-foreground">No assembly steps yet. Review any missing instructions.</p>}
    {plan.requirements.length > 6 && <input className={field} type="search" value={search}
      aria-label="Filter requirements" placeholder="Filter requirements" onChange={e => setSearch(e.target.value)} />}
    {(["part", "hardware", "tool", "supply", "step"] as const).map(kind => {
      const rows = plan.requirements.filter(r => r.kind === kind && visible(r) &&
        [r.name, r.variant, r.revision].join(" ").toLowerCase().includes(search.toLowerCase()));
      if (!rows.length) return null;
      return <section key={kind} className="grid gap-2">
        <h3 className="font-semibold">{{ part: "Printable parts", hardware: "Hardware", supply: "Supplies", tool: "Tools", step: "Assembly" }[kind]}</h3>
        {rows.map(row => {
          const state = states.get(row.id)!;
          const file = data.files.find(f => f.id === row.fileId);
          const step = row.kind === "step";
          const done = row.status === "done";
          const skipped = row.status === "skip";
          const have = counted.requirements.find(r => r.id === row.id)!.have;
          const held = editor.held?.find(request => request.requirementId === row.id);
          const missing = Math.max(0, state.quantity - have);
          return <article key={row.id} className={card}>
            <h4 className="font-semibold">{row.name} {row.variant} {row.revision}{row.optional && " · Optional"}</h4>
            {file && <p className="text-xs">{file.path || file.filename}</p>}
            {skipped ? <p>Skipped</p> : step ? <p>{done ? "Complete" : "Open"}</p> :
              <p>{held ? row.have + " set aside" : have + " on hand"} · {state.quantity} required · {missing} {kind === "part" ? "to print" : "to get"}</p>}
            {kind === "hardware" && <ReserveHardware hardware={hardware} modelSetId={modelSetId} build={build}
              requirementId={row.id} held={held} requested={needs.get(row.id)?.requested} disabled={disabled} />}
            {row.location && <p>Stored · {row.location}</p>}
            {explain(row)}
            {!disabled && <div className="flex flex-wrap gap-2">
              {!skipped && step && <Button size="sm" disabled={!done && (state.applies !== "yes" || !!state.issues.length)}
                onClick={() => update({ ...row, status: done ? "open" : "done", completedAt: done ? undefined : new Date().toISOString() })}>
                {done ? "Reopen step" : "Complete step"}</Button>}
              {!held && !skipped && !step && missing > 0 && state.applies === "yes" && <Button size="sm" variant="outline"
                onClick={() => update({ ...row, have: row.have + missing })}>Mark on hand</Button>}
              {!held && row.optional && !done && <Button size="sm" variant="outline"
                onClick={() => update({ ...row, status: skipped ? "open" : "skip" })}>{skipped ? "Restore" : "Skip"}</Button>}
              <Button size="sm" variant="ghost" onClick={() => edit(row)}>Edit</Button>
            </div>}
          </article>;
        })}
      </section>;
    })}
  </section>;
}
