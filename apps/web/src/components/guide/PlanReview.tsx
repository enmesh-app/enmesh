import { useRef, useState } from "react";
import { Box, Check, ListChecks, Layers, Wrench, X } from "lucide-react";
import { applySuggestions, BuildPlanSchema, draftPlan, type Build, type GuideData, type Suggestion } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Citation } from "./Citation.js";
import { field } from "./fields.js";

export type DraftTarget = { build?: Build; data: GuideData; name: string; pending?: number };
const labels = { choice: "Choices", part: "Parts", hardware: "Hardware", step: "Steps" };
const icons = { choice: Layers, part: Box, hardware: Wrench, step: ListChecks };
type ReviewRow = Suggestion & { selected?: boolean; dismissed?: boolean };
const pageSize = 10;

function problem(row: ReviewRow) {
  if (!row.name.trim()) return "Enter a name.";
  if (row.name.length > 250) return "Shorten the name or instruction to 250 characters.";
  if (row.kind === "choice" && !row.options?.some(s => s.trim())) return "Enter an alternative.";
  if (row.options?.some(s => s.trim().length > 250)) return "Shorten each alternative to 250 characters.";
  if ((row.kind === "part" || row.kind === "hardware") && (!row.quantity ||
    !Number.isInteger(row.quantity) || row.quantity < 1 || row.quantity > 10000)) return "Enter a count from 1 to 10,000.";
}

function SuggestionRow({ row, update }: { row: ReviewRow; update: (patch: Partial<ReviewRow>) => void }) {
  const Icon = icons[row.kind];
  const issue = row.selected && problem(row);
  return <article className={`grid min-w-0 gap-2 rounded-lg border p-3 ${row.selected ? "border-primary/60 bg-primary/5" : "border-border bg-card"}`}>
    <div className="flex items-center justify-between gap-2">
      <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
        <input type="checkbox" className="size-4 accent-primary" checked={!!row.selected}
          aria-label={"Include " + row.name} onChange={e => update({ selected: e.target.checked })} />
        <Icon size={15} aria-hidden />{labels[row.kind]}
      </label>
      <Button size="sm" variant="ghost" onClick={() => update({ selected: false, dismissed: true })}>
        <X size={13} aria-hidden />Dismiss
      </Button>
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 basis-40 text-xs">{row.kind === "choice" ? "Question" : row.kind === "step" ? "Instruction" : "Name"}
        <input className={field} value={row.name} onChange={e => update({ name: e.target.value })} />
      </label>
      {row.kind === "part" && <label className="w-24 text-xs">Revision
        <input className={field} placeholder="Unknown" maxLength={250} value={row.revision ?? ""}
          onChange={e => update({ revision: e.target.value || undefined })} />
      </label>}
      {(row.kind === "part" || row.kind === "hardware") && <label className="w-24 text-xs">Quantity
        <input type="number" className={field + " font-mono"} min={1} max={10000} placeholder="Unknown"
          value={row.quantity ?? ""} onChange={e => update({ quantity: e.target.value ? Number(e.target.value) : undefined })} />
      </label>}
    </div>
    {issue && <p className="text-xs text-amber-700 dark:text-amber-300">{issue}</p>}
    <p className="text-xs text-muted-foreground">{row.why}</p>
    {row.options && <label className="text-xs">Alternatives · one per line
      <textarea className={field + " font-mono"} rows={Math.min(4, row.options.length)} value={row.options.join("\n")}
        onChange={e => update({ options: e.target.value.split("\n") })} />
    </label>}
    {row.files.length > 0 && <details open={row.kind === "part"} className="min-w-0 text-xs">
      <summary className="cursor-pointer text-primary">File evidence · {row.files.length}</summary>
      <ul className="mt-1 max-h-36 overflow-y-auto">{row.files.map(({ label, listing, file }) =>
        <li key={file?.id ?? listing?.item.id} className="py-0.5"><span className="font-mono">{label}</span>
          {file && <span className="ml-2 text-muted-foreground">In Hub</span>}
          {listing && <Citation entry={listing} />}</li>)}</ul>
    </details>}
    {row.sources.map(entry => <blockquote key={entry.section + entry.item.id} className="border-l-2 border-primary/60 pl-2 text-xs">
      {entry.item.text}<Citation entry={entry} />
    </blockquote>)}
  </article>;
}

export function PlanReview({ target, busy, cancel, save }: {
  target: DraftTarget; busy: boolean; cancel: () => void; save: (build: Omit<Build, "updatedAt">) => void;
}) {
  const { data, build, pending } = target;
  const [name, setName] = useState(target.name);
  const [base] = useState(() => build?.plan ?? BuildPlanSchema.parse({ name: "Draft", baseline: data.records.at(-1)?.version ?? 0 }));
  const [draft] = useState(() => draftPlan(data, base));
  const [rows, setRows] = useState<ReviewRow[]>(draft.rows);
  const [filter, setFilter] = useState("All");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  function turnPage(index: number) {
    setPage(index);
    search.current?.focus({ preventScroll: true });
    search.current?.scrollIntoView({ block: "start" });
  }
  const [error, setError] = useState("");
  const selected = rows.filter(r => r.selected);
  const incomplete = selected.filter(problem);
  const visible = rows.filter(r => !r.dismissed);
  const matches = visible.filter(r => (filter === "All" || labels[r.kind] === filter || filter === "Selected" && r.selected)
    && (!term || [r.name, ...r.files.map(f => f.label), ...r.sources.map(s => s.item.text)]
      .some(s => s.toLowerCase().includes(term.toLowerCase()))));
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const start = Math.min(last, page) * pageSize;
  function apply() {
    try {
      const plan = applySuggestions({ ...base, name }, selected.map(r => ({
        ...r, options: r.options && [...new Set(r.options.map(s => s.trim()).filter(Boolean))],
        revision: r.revision?.trim() || undefined,
      })), () => crypto.randomUUID());
      save({ id: build?.id ?? crypto.randomUUID(), revision: build?.revision ?? 0, plan });
    } catch {
      setError("Review names, counts and alternatives. Use up to 250 characters per alternative and 2,000 alternatives per choice. A build can hold 500 choices and 2,000 items.");
    }
  }
  return <>
    <div className="grid min-h-0 min-w-0 gap-3 overflow-y-auto px-1 text-sm [overflow-wrap:anywhere]">
      <div className="grid gap-1">
        <h3 className="font-semibold">Review build plan{build && " · " + name}</h3>
        <p className="text-muted-foreground">Select what you need. Choices stay open. Adding a part never queues a print.</p>
        {!build && <label className="mt-1 text-xs">Build name<input autoFocus className={field} maxLength={250}
          placeholder="Name this build" value={name} onChange={e => setName(e.target.value)} /></label>}
        {!!pending && <p className="text-xs">This draft excludes {pending} pending source {pending === 1 ? "change" : "changes"}. Review Source changes in the guide to include updates.</p>}
        {!!draft.gaps.length && <p className="text-xs text-amber-700 dark:text-amber-300">
          {data.records.length ? "Incomplete sources · " + draft.gaps.join(", ") : "Local files only. No captured instructions."}
        </p>}
        {!!draft.context.length && <details className="text-xs">
          <summary className="cursor-pointer">Replies for context only · {draft.context.length}</summary>
          {draft.context.map(entry => <div key={entry.item.id} className="mt-2">
            {entry.item.kind === "reply" && <p>Direct question · {entry.item.question || "Missing"}</p>}
            {entry.item.text}<Citation entry={entry} />
          </div>)}
        </details>}
      </div>
      {!!rows.length && <div className="grid gap-2">
        <input ref={search} type="search" className={field} aria-label="Search suggestions" value={term} placeholder="Search names, files and instructions"
          onChange={e => { setTerm(e.target.value); setPage(0); }} />
        <div className="flex flex-wrap gap-1">
          {["All", ...Object.values(labels), "Selected"].map(label =>
            <Button key={label} size="sm" variant={filter === label ? "secondary" : "ghost"} aria-pressed={filter === label}
              onClick={() => { setFilter(label); setPage(0); }}>{label} · {label === "All" ? visible.length :
                label === "Selected" ? selected.length : visible.filter(r => labels[r.kind] === label).length}</Button>)}
        </div>
        {visible.length < rows.length && <Button size="sm" variant="outline" onClick={() =>
          setRows(rows.map(r => ({ ...r, dismissed: false })))}>Restore dismissed · {rows.length - visible.length}</Button>}
      </div>}
      {!matches.length && <p className="py-4 text-muted-foreground">{!rows.length ?
        "No new suggestions. You can add items manually in Workbench." : "No matching suggestions."}</p>}
      {matches.slice(start, start + pageSize).map(row => <SuggestionRow key={row.key} row={row} update={patch => {
        setError("");
        setRows(rows.map(r => r === row ? { ...r, ...patch } : r));
      }} />)}
      {last > 0 && <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="outline" disabled={!start} onClick={() => turnPage(start / pageSize - 1)}>Previous</Button>
        {start + 1}–{Math.min(start + pageSize, matches.length)} of {matches.length}
        <Button size="sm" variant="outline" disabled={page >= last} onClick={() => turnPage(page + 1)}>Next</Button>
      </div>}
    </div>
    <div className="grid shrink-0 gap-2 border-t border-border pt-3">
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {!!incomplete.length && <p role="status" className="text-xs">Finish {incomplete.length} selected {incomplete.length === 1 ? "item" : "items"} before saving.</p>}
      <div className="flex justify-between gap-2">
        <Button variant="outline" disabled={busy} onClick={cancel}>Back</Button>
        <Button disabled={busy || !name.trim() || !selected.length || !!incomplete.length} onClick={apply}>Apply selected · {selected.length}</Button>
      </div>
    </div>
  </>;
}
