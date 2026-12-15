import { useState } from "react";
import { BuildPlanSchema, type BuildPlan, type Decision, type Requirement } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Choice, field, card, type Editor } from "./fields.js";
import { RuleEditor, pairs } from "./RuleEditor.js";

export function ItemEditor({ editor, initial, submit, close }: {
  editor: Editor; initial: Decision | Requirement; submit: (plan: BuildPlan) => void; close: () => void;
}) {
  const [item, set] = useState(initial);
  const [choices, setChoices] = useState("options" in initial ? initial.options.join("\n") : "");
  const [filter, setFilter] = useState("");
  const [invalid, setInvalid] = useState(false);
  const { plan, data } = editor;
  const question = "answers" in item;
  const files = data.files.filter(f => !question && (item.fileId === f.id || (f.path || f.filename).toLowerCase().includes(filter.toLowerCase())));
  function save() {
    const updated = { ...plan };
    if ("answers" in item) {
      const options = item.kind === "measure" ? [] : [...new Set(choices.split("\n").map(s => s.trim()).filter(Boolean))];
      const answers = item.kind === "measure" ? item.answers : item.answers.filter(a => options.includes(a));
      const decision = { ...item, options, answers };
      updated.decisions = plan.decisions.some(q => q.id === item.id) ?
        plan.decisions.map(q => q.id === item.id ? decision : q) : [...plan.decisions, decision];
    } else {
      const requirement = !item.optional && item.status === "skip" ? { ...item, status: "open" as const } : item;
      updated.requirements = plan.requirements.some(r => r.id === item.id) ?
        plan.requirements.map(r => r.id === item.id ? requirement : r) : [...plan.requirements, requirement];
    }
    const result = BuildPlanSchema.safeParse(updated);
    if (!result.success) { setInvalid(true); return; }
    submit(result.data);
  }
  return <form className={card} onSubmit={event => { event.preventDefault(); save(); }}>
    <h4 className="font-semibold">{question ? "Decision" : "Build requirement"}</h4>
    <label>{question ? "Question" : "Name"}<input className={field} required maxLength={250} value={item.name}
      onChange={e => set({ ...item, name: e.target.value })} /></label>
    {question ? <>
      <Choice label="Answer type" value={item.kind} options={[["one","Choose one"],["several","Choose several"],["measure","Measurement"]]}
        onChange={kind => set({ ...item, kind: kind as Decision["kind"], answers: [], unit: undefined })} />
      {item.kind === "measure" ? <label>Unit<input className={field} required maxLength={30} value={item.unit ?? ""}
        onChange={e => set({ ...item, unit: e.target.value })} /></label> :
        <label>Alternatives, one per line<textarea required className={field} rows={4} value={choices}
          onChange={e => setChoices(e.target.value)} /></label>}
    </> : <>
      <Choice label="Type" value={item.kind} options={pairs(["part","hardware","supply","tool","step"])}
        disabled={plan.requirements.some(r => r.id === item.id)}
        onChange={kind => set({ ...item, kind: kind as Requirement["kind"], fileId: undefined, digest: undefined,
          revision: undefined, variant: undefined, amounts: [], quantity: 1, have: 0 })} />
      {item.kind === "part" && <>
        <div className="grid gap-2 sm:grid-cols-2">
          <label>Variant<input className={field} value={item.variant ?? ""} maxLength={250}
            onChange={e => set({ ...item, variant: e.target.value || undefined })} /></label>
          <label>Revision<input className={field} placeholder="Unknown" maxLength={250} value={item.revision ?? ""}
            onChange={e => set({ ...item, revision: e.target.value || undefined })} /></label>
        </div>
        <label>Filter available files<input className={field} type="search" value={filter} onChange={e => setFilter(e.target.value)} /></label>
        <Choice label="Selected file" value={item.fileId} empty="No file yet" options={files.map(f => [f.id, f.path || f.filename])}
          onChange={id => set({ ...item, fileId: id || undefined, digest: files.find(f => f.id === id)?.sha256 || undefined })} />
      </>}
      {item.kind !== "step" && <>
        <div className="grid grid-cols-2 gap-2">
          <label>Required<input type="number" min="1" max="10000" required className={field} value={item.quantity || ""}
            onChange={e => set({ ...item, quantity: Number(e.target.value) })} /></label>
          <label>{item.kind === "hardware" ? "Set aside outside shared stock" : "On hand outside the queue"}<input type="number" min="0" max="10000" required className={field} value={item.have}
            onChange={e => set({ ...item, have: Number(e.target.value) })} /></label>
        </div>
        <label>Storage location<input className={field} maxLength={4000} value={item.location}
          onChange={e => set({ ...item, location: e.target.value })} /></label>
      </>}
    </>}
    <RuleEditor editor={editor} item={item} set={set} />
    {invalid && <p role="alert">Review the name, alternatives, units and conditions. Complete each field or remove the rule.</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" size="sm" disabled={editor.disabled}>Review changes</Button>
      <Button size="sm" variant="ghost" onClick={close}>Cancel</Button>
    </div>
  </form>;
}
