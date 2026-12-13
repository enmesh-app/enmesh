import { useRef, useState } from "react";
import { StudioReviewSchema, type StudioReview } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { card, field, type Editor } from "./fields.js";

function Summary({ review }: { review: StudioReview }) {
  return <div className="grid gap-1 text-sm">
    <p>{review.name} · {review.variant ?? "Base part"} · {review.profile}</p>
    <p>{review.decision === "revise" ? "Needs changes" : "Slice reviewed"} · {review.findings} findings</p>
    <p className="font-mono text-xs">Revision {review.revision}</p>
    <details>
      <summary className="cursor-pointer">Source and slice identifiers</summary>
      <p>Project {review.project}</p><p>Job {review.job}</p>
      <p>Source SHA-256 {review.sha256}</p><p>G-code SHA-256 {review.gcode}</p>
    </details>
  </div>;
}

export function StudioReviews({ editor }: { editor: Editor }) {
  const { plan, disabled, save } = editor;
  const history = plan.studioReviews ?? [];
  const [draft, setDraft] = useState<StudioReview>();
  const [part, setPart] = useState("");
  const [error, setError] = useState("");
  const read = useRef(0);
  const current = new Map(history.map(row => [row.part, row.review]));
  const target = part.trim();
  const previous = current.get(target);
  const same = draft && previous && JSON.stringify(previous) === JSON.stringify(draft);
  async function load(file?: File) {
    const epoch = ++read.current;
    setDraft(undefined);
    setError("");
    if (!file) return;
    try {
      if (file.size > 16384) throw new Error();
      const review = StudioReviewSchema.parse(JSON.parse(await file.text()));
      if (epoch !== read.current) return;
      const match = [...current].find(([, r]) => r.project === review.project && r.name === review.name);
      setPart(match?.[0] ?? review.name);
      setDraft(review);
    } catch {
      if (epoch === read.current) setError("Choose a Studio review JSON file up to 16 KiB.");
    }
  }
  return <details className={card}>
    <summary className="cursor-pointer font-semibold">Studio reviews · {history.length}</summary>
    <p>Choose the review file that you exported from Studio. Compare its identifiers with the original before you link it.</p>
    <p>Hub keeps your previous reviews and print progress. A slice review does not mark a part complete.</p>
    <label>Import review for {plan.name}
      <input type="file" accept=".json" className={field} disabled={disabled || history.length >= 250}
        onChange={e => void load(e.target.files?.[0])} />
    </label>
    {error && <p role="alert">{error}</p>}
    {draft && <div className={card}>
      <label>Part in this build<input className={field} value={part} maxLength={250} disabled={disabled}
        onChange={e => setPart(e.target.value)} list="studio-parts" /></label>
      <datalist id="studio-parts">{[...current.keys()].map(p => <option key={p} value={p} />)}</datalist>
      {previous && <><h4 className="font-semibold">Current review</h4><Summary review={previous} /></>}
      <h4 className="font-semibold">Incoming review</h4><Summary review={draft} />
      {previous && !same && <p role="status">Review this change. Earlier prints still refer to the previous part.</p>}
      <Button disabled={!target || disabled || !!same} onClick={() => save({
        ...plan, studioReviews: [...history, { part: target, review: draft }],
      })}>{same ? "Already linked" : previous ? "Accept changed review" : "Link review"}</Button>
    </div>}
    {history.length > 0 && <details>
      <summary className="cursor-pointer">Review history</summary>
      {[...history].reverse().map(({ part: name, review }, index) =>
        <div className={card} key={index}><h4>{name}</h4><Summary review={review} /></div>)}
    </details>}
  </details>;
}
