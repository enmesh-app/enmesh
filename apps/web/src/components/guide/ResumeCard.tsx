import { useState } from "react";
import { activeStudioReviews, withHardware, evidenceId, currentSources, resumeBuild, type Build, type Attempt } from "@enmesh/shared";
import { Citation } from "./Citation.js";
import { Button } from "@enmesh/ui";
import { field, type Editor } from "./fields.js";

const stamp = (date: string) => new Date(date).toLocaleString();
export function ResumeCard({ editor, build, attempts, changes }: {
  editor: Editor; build: Build; attempts: Attempt[]; changes: number;
}) {
  const state = resumeBuild({ ...build, plan: withHardware(build.plan, editor.held ?? []) }, editor.data, attempts, changes);
  const { plan, disabled } = editor;
  const [notes, setNotes] = useState(plan.notes);
  const [next, setNext] = useState(plan.next);
  const [show, setShow] = useState(false);
  const [inventory, setInventory] = useState(false);
  const jump = () => {
    const target = document.getElementById(state.next.target);
    if (target) { target.tabIndex = -1; target.focus(); target.scrollIntoView({ block: "start" }); }
  };
  const currentReviews = new Map(activeStudioReviews(plan).map(row => [row.part, row.review]));
  const pending = state.unknown[0];
  const failed = state.failed.length;
  const sources = new Map(currentSources(editor.data.records).flatMap(s => s.entries).map(e => [evidenceId(e), e]));
  const active = [...plan.decisions, ...plan.requirements];
  return <section className="grid min-w-0 gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm">
    <div>
      <h3 className="font-semibold">Where you stopped</h3>
      <p>{state.last ? state.last.label + " · " + stamp(state.last.date) : "No completed milestone yet"}</p>
      <p className="text-xs text-muted-foreground">Last activity · {stamp(state.lastActivity)}</p>
      {!!attempts.length && <p>{state.confirmed} confirmed plates · {state.queued.length} queued</p>}
      {state.activeStep && <p>Assembly · {state.activeStep.name}</p>}
    </div>
    <div>
      <h3 className="font-semibold">Needs review</h3>
      {pending && <p className="text-amber-800 dark:text-amber-300">{pending.plate} · outcome unknown · last {pending.status} on {stamp(pending.updatedAt)}</p>}
      <p>{state.missing.length} missing items · {changes} source changes · {state.blockers.length} open issues</p>
      {[...currentReviews].map(([part, review]) => (
        <p key={part}>Studio · {part} · {review.variant ?? review.name} · {review.revision.slice(0, 8)} · {
          review.decision === "revise" ? "Needs changes" : "Slice reviewed"} · {review.findings} findings</p>
      ))}
      {failed > 0 && <p>{failed} failed attempts in history</p>}
    </div>
    <div className="grid min-w-0 gap-1">
      <h3 className="font-semibold">Next action</h3>
      <Button className="h-auto min-h-9 whitespace-normal py-2" onClick={jump}>{state.next.label}</Button>
      {plan.next && <p className="whitespace-pre-wrap">Your plan · {plan.next}</p>}
    </div>
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>All decisions · {plan.decisions.length}</Button>
      <Button size="sm" variant="outline" aria-expanded={inventory} onClick={() => setInventory(!inventory)}>Inventory and notes</Button>
    </div>
    {show && <ol className="grid gap-2">
      {plan.decisions.map(q => {
        const source = q.evidence && sources.get(q.evidence);
        const uses = active.filter(r => r.when.some(w => w.question === q.id) ||
          ("amounts" in r && r.amounts.some(a => a.when.question === q.id)));
        return <li key={q.id} className="border-t border-border pt-2">
          <p>{q.name} · {q.answers.join(", ") || "Open"} {q.unit} {state.states.get(q.id)?.applies === "no" && "· Inactive"}</p>
          <p className="text-xs">{q.reason ? "Your reason · " + q.reason : "No reason recorded"}</p>
          {source && <Citation entry={source} />}
          {uses.length > 0 && <p className="text-xs">Affects · {uses.map(u =>
            u.name + ("revision" in u && u.revision ? " " + u.revision : "")).join(", ")}</p>}
        </li>;
      })}
    </ol>}
    {inventory && <div className="grid gap-2">
      {state.missing.map(({ row, count }) => <p key={row.id}>{row.kind === "part" ? "To print" : "To get"} · {row.name} × {count}</p>)}
      {plan.requirements.filter(r => r.location).map(r => <p key={r.id}>{r.name} · {r.location}</p>)}
      <label>Next-step note<input className={field} value={next} readOnly={disabled} maxLength={4000}
        onChange={e => setNext(e.target.value)} /></label>
      <label>Workbench notes<textarea className={field} value={notes} readOnly={disabled} maxLength={4000}
        onChange={e => setNotes(e.target.value)} /></label>
      {!disabled && <Button size="sm" onClick={() => editor.save({ ...plan, notes, next })}>Save notes</Button>}
    </div>}
  </section>;
}
