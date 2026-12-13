import { useState } from "react";
import { corrections, currentSources, evidenceId, partSuggestions, resolvePlan, type GuideData } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { card, field, type Editor } from "./fields.js";
import { Citation } from "./Citation.js";

export function Corrections({ data, editor }: { data: GuideData; editor?: Editor }) {
  const [editing, setEditing] = useState("");
  const plan = editor?.plan;
  const parts = partSuggestions(data);
  const groups = corrections(data, plan);
  const sections = currentSources(data.records);
  const gaps = sections.filter(s => s.coverage !== "complete" && s.coverage !== "empty");
  const open = sections.flatMap(s => s.entries)
    .filter(({ item }) => item.kind === "reply" && item.reviewContext);
  const states = plan && resolvePlan(plan, data.files);
  const items = plan ? [...plan.decisions, ...plan.requirements] : [];
  return (
    <section className="grid min-w-0 gap-3 text-sm">
      <h3 className="font-semibold">Corrections and warnings</h3>
      {gaps.length > 0 && <p className="text-xs text-muted-foreground">
        Coverage gaps · {gaps.map(s => s.section + " (" + (s.coverage ?? "not captured") + ")").join(" · ")}
      </p>}
      {!groups.size && <p className="text-muted-foreground">No clear updates in the saved text. Review the sources for missing instructions.</p>}
      {!!open.length && <details className="rounded-md border border-amber-500/50 p-2">
        <summary className="cursor-pointer">Review reply context · {open.length}</summary>
        {open.map(entry => <div key={evidenceId(entry)} className="mt-2">
          <p>{entry.item.text}</p>
          <p className="text-xs text-muted-foreground">{entry.item.kind === "reply" && entry.item.question ?
            "Direct question · " + entry.item.question : "Direct question missing"}</p>
          <Citation entry={entry} />
        </div>)}
      </details>}
      <datalist id="part-names">{[...new Set(parts.map(p => p.part))].map(p => <option key={p} value={p} />)}</datalist>
      {[...groups].map(([part, rows]) => (
        <div key={part} className={card}>
          <div className="flex flex-wrap gap-2 font-semibold">{part}
            {rows.length > 1 && <span className="font-normal text-muted-foreground">Compare {rows.length} statements for conflicts</span>}
          </div>
          {rows.map(({ entry, match, revision, date, explicit }) => {
            const key = evidenceId(entry);
            const affected = items.filter(row => row.evidence === key || (match && row.name === match.part));
            const other = affected.length > 0 && affected.every(row => states?.get(row.id)?.applies === "no");
            const rest = plan?.matches.filter(m => m.evidence !== key) ?? [];
            return (
              <article className="grid min-w-0 gap-1 border-t border-border py-2" key={key}>
                <div className="text-xs font-medium text-primary">
                  {match ? "Your match" : "Review match"} · {revision ?? "Unknown version"}
                  {explicit && " · Text mentions v" + explicit}{date && " · " + date}
                </div>
                <p>{entry.item.text}</p>
                <Citation entry={entry} />
                {affected.length > 0 && <p className="text-xs">{other ? "Other variant" : "Affects"} · {affected.map(a => a.name).join(", ")}</p>}
                {editor && !editor.disabled && (editing === key ?
                  <form className="grid gap-2 sm:grid-cols-2" onSubmit={event => {
                    event.preventDefault();
                    const fields = new FormData(event.currentTarget);
                    const name = String(fields.get("part")).trim();
                    if (!name) return;
                    editor.save({ ...editor.plan, matches: [...rest, { evidence: key, part: name,
                      revision: String(fields.get("revision")).trim() || undefined }] });
                    setEditing("");
                  }}>
                    <label>Part<input required className={field} maxLength={250} name="part" list="part-names" defaultValue={part === "Unassigned" ? "" : part} /></label>
                    <label>Version<input className={field} maxLength={250} name="revision" placeholder="Unknown" defaultValue={revision} /></label>
                    <Button size="sm" type="submit">Confirm match</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing("")}>Cancel</Button>
                  </form> :
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="outline" onClick={() => setEditing(key)}>{match ? "Change match" : "Match to part"}</Button>
                    {match && <Button size="sm" variant="ghost" onClick={() => editor.save({ ...editor.plan, matches: rest })}>Remove match</Button>}
                  </div>)}
              </article>
            );
          })}
        </div>
      ))}
      {!editor && groups.size > 0 && <p className="text-xs text-muted-foreground">Create a build to record your own matches.</p>}
      {!!parts.length && <details>
        <summary className="cursor-pointer">Suggested file groups · {parts.length}</summary>
        <p className="my-2 text-xs text-muted-foreground">Similar filenames suggest alternatives. Review each group before you choose a file.</p>
        {parts.map((p, i) => <div key={i} className="border-t border-border py-2">
          <p>{p.part} · {p.revision ?? "Unknown version"}</p>
          <p className="text-xs text-muted-foreground">{p.names.join(" · ")}</p>
        </div>)}
      </details>}
    </section>
  );
}
