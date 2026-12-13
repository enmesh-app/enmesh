import { useState } from "react";
import { resolvePlan, impact, reviewSources, type Build, type Change, type GuideData } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Citation } from "./Citation.js";
import { card, type Editor } from "./fields.js";

export function SourceReview({ editor, all, builds, review }: {
  editor: Editor; all: GuideData; builds: Build[]; review: ReturnType<typeof reviewSources>;
}) {
  const [showHistory, show] = useState(false);
  if (!review.changes.length && !review.history.length) return null;
  const { plan } = editor;
  const states = resolvePlan(plan, all.files);
  const ordered = review.changes.map(change => ({ change, name: impact(plan, change, all.files).part ?? "" }));
  const renderChange = (change: Change) => {
    const { before, after, action } = change;
    const { part, related, measurements } = impact(plan, change, all.files);
    const affected = builds.filter(b => impact(b.plan, change, all.files).related.length);
    const apply = (decision: "accept" | "skip") =>
      editor.save({ ...plan, reviews: [...(plan.reviews ?? []), { key: change.key, action: decision }] });
    return <article className={card} key={change.key}>
      <h4 className="font-semibold">{part ?? "Unassigned"} · {after ? before ? "Changed" : "Added" : "Removed"}
        {action && (action === "accept" ? " · Accepted" : " · Skipped")}</h4>
      {before && <div><p>Earlier · {before.item.text}</p><Citation entry={before} /></div>}
      {after && <div><p>New · {after.item.text}</p><Citation entry={after} /></div>}
      {!related.length && <p>Part or version uncertain. Review this change.</p>}
      {related.map(row => <p key={row.id} className="text-xs">
        {row.name} · {"answers" in row ? row.answers.join(", ") || "Decision open" :
          row.kind === "step" ? row.status === "done" ? "Review completed step" : "Step" :
          (row.revision ?? "Unknown version") + " × " + states.get(row.id)!.quantity}
      </p>)}
      {!!measurements.length && <p>Review {measurements.length} affected measurements.</p>}
      {!!affected.length && <p>Linked builds · {affected.map(b => b.plan.name).join(", ")}</p>}
      {!action && !editor.disabled && <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => apply("accept")}>Accept for this build</Button>
        <Button size="sm" variant="outline" onClick={() => apply("skip")}>Skip change</Button>
      </div>}
    </article>;
  };
  return <section id="source-changes" className="grid min-w-0 gap-2 text-sm">
    <h3 className="font-semibold">Source changes · {review.changes.length} open</h3>
    <p className="text-xs text-muted-foreground">Accept updates the reference text for this build. Your files, decisions and progress stay as you saved them.</p>
    {ordered.sort((a, b) => a.name.localeCompare(b.name)).map(row => renderChange(row.change))}
    {!!review.history.length && <>
      <Button variant="outline" size="sm" aria-expanded={showHistory} onClick={() => show(!showHistory)}>
        Review history · {review.history.length}
      </Button>
      {showHistory && review.history.map(renderChange)}
    </>}
  </section>;
}
