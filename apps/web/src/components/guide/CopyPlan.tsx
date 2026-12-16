import { useState } from "react";
import { Copy, FileWarning } from "lucide-react";
import type { Build, CopyBuild, GuideFile } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { field } from "./fields.js";
import { toggle } from "./RuleEditor.js";

const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

export function CopyPlan({ source, files, busy, cancel, save }: {
  source: Build; files: GuideFile[]; busy: boolean; cancel: () => void; save: (input: CopyBuild) => void;
}) {
  const { plan } = source;
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const answered = plan.decisions.filter(q => q.answers.length);
  const reasons = [...plan.decisions, ...plan.requirements].filter(row => row.reason);
  const [keepAnswers, setAnswers] = useState(() => answered.map(q => q.id));
  const [keepReasons, setReasons] = useState<string[]>([]);
  const fileById = new Map(files.map(f => [f.id, f]));
  const linked = [...plan.requirements, ...(plan.measurements ?? []).flatMap(m => [m.first, m.second])];
  const warnings = linked.flatMap(row => {
    if (!row.fileId) return [];
    const file = fileById.get(row.fileId);
    const issue = !file ? "File missing" : !row.digest ? "Version unknown" :
      row.digest !== file.sha256 ? "File changed" : "";
    return issue ? [row.name + " · " + issue + (file ? " · " + (file.path || file.filename) : "")] : [];
  });
  const steps = plan.requirements.filter(r => r.kind === "step").length;

  return <>
    <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto px-1 text-sm [overflow-wrap:anywhere]">
      <div className="grid gap-2">
        <h3 className="flex items-center gap-2 font-semibold"><Copy className="size-4 shrink-0 text-primary" aria-hidden />Copy plan from {plan.name}</h3>
        <label className="grid gap-1 text-xs">New build name
          <input className={field} autoFocus maxLength={250} value={name} disabled={busy}
            placeholder="Name this version" onChange={e => setName(e.target.value)} />
        </label>
      </div>
      <div className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
        <h4 className="font-semibold">What carries over</h4>
        <p>{count(plan.decisions.length, "decision")} · {count(plan.requirements.length - steps, "item")} · {count(steps, "step")}</p>
        <p className="text-xs">The copy keeps rules, dependencies, quantities, file revisions, measurements and sources.
          It keeps your choices about which source changes to use.</p>
        {!!plan.requirements.length && <details>
          <summary className="cursor-pointer text-xs text-primary">Review items and steps</summary>
          <ul className="mt-2 grid gap-1 text-xs">
            {plan.requirements.map(row => <li key={row.id}>
              {[row.kind === "step" ? "Step" : row.quantity + " ×", row.name, row.variant, row.revision,
                row.fileId && fileById.get(row.fileId)?.filename].filter(Boolean).join(" ")}
            </li>)}
          </ul>
        </details>}
      </div>
      {!!warnings.length && <div className="rounded-lg border border-amber-500/40 p-3 text-amber-800 dark:text-amber-300">
        <h4 className="flex items-center gap-2 font-semibold"><FileWarning className="size-4" aria-hidden />Review file revisions</h4>
        <p className="my-1 text-xs">Hub keeps the saved references. Review these files in the new build before printing.</p>
        <ul className="text-xs">{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
      </div>}
      <p className="text-xs text-muted-foreground">All steps start open. The copy has no parts on hand, reservations,
        plate history, costs, approvals, workbench notes or queue entries. The original build stays unchanged.</p>
      {(["answers", "reasons"] as const).map(kind => {
        const answers = kind === "answers";
        const rows = answers ? answered : reasons;
        if (!rows.length) return null;
        const selected = answers ? keepAnswers : keepReasons;
        const set = answers ? setAnswers : setReasons;
        const all = selected.length === rows.length;
        return <fieldset key={kind} disabled={busy} className="grid min-w-0 gap-1">
          <legend className="sr-only">Keep {kind}</legend>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h4 className="font-semibold">{answers ? "Answers" : "Reasons and instructions"} · {selected.length} of {rows.length}</h4>
            <Button size="sm" variant="outline" onClick={() => set(all ? [] : rows.map(r => r.id))}>
              {all ? "Clear" : "Keep all"} {kind}
            </Button>
          </div>
          <div className="divide-y divide-border">
            {rows.map(row => <label key={row.id} className="flex cursor-pointer items-start gap-3 py-2">
              <input className="mt-1 size-4 shrink-0 accent-primary" type="checkbox" checked={selected.includes(row.id)}
                aria-label={`Keep ${answers ? "answer" : "reason"} for ${row.name}`}
                onChange={() => set(toggle(selected, row.id))} />
              <span className="grid min-w-0 gap-0.5">{row.name}
                <span className="whitespace-pre-wrap text-xs text-muted-foreground">{answers && "answers" in row ?
                  [row.answers.join(", "), row.unit].filter(Boolean).join(" ") : row.reason}</span>
              </span>
            </label>)}
          </div>
        </fieldset>;
      })}
    </div>
    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border pt-3">
      <Button variant="outline" disabled={busy} onClick={cancel}>Back</Button>
      <Button disabled={busy || !name.trim() || name.trim().toLowerCase() === plan.name.toLowerCase()}
        onClick={() => save({ id, sourceId: source.id, sourceRevision: source.revision, name: name.trim(), keepAnswers, keepReasons })}>
        Create copy
      </Button>
    </div>
  </>;
}
