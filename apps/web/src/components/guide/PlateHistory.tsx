import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { hasOutcome, materialTotals, withHardware, countedPlan, matchesOutput, resolvePlan, type Attempt, type Build, type Outcome, type QueueBuild } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { api } from "../../lib/api.js";
import { AttemptMaterials, BuildCosts } from "./AttemptMaterials.js";
import { card, Choice, field, type Editor } from "./fields.js";

function Resolve({ row, record }: { row: Attempt; record: (outcome: Outcome) => void }) {
  const [partial, show] = useState(false);
  const [amounts, change] = useState<Record<string, number>>({});
  return <>
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" onClick={() => record({ attemptId: row.id, status: "done" })}>Confirm all usable</Button>
      <Button size="sm" variant="outline" onClick={() => show(!partial)}>Partial result</Button>
      <Button size="sm" variant="outline" onClick={() => record({ attemptId: row.id, status: "failed" })}>Failed</Button>
    </div>
    {partial && <form className="grid gap-2" onSubmit={event => {
      event.preventDefault();
      record({ attemptId: row.id, status: "partial", usable: row.outputs.map(o => ({ part: o.part, quantity: amounts[o.part]! })) });
    }}>
      {row.outputs.map(o => <label key={o.part}>{o.name} · usable out of {o.quantity * row.copies}
        <input className={field} type="number" required min={0} max={o.quantity * row.copies}
          value={amounts[o.part] ?? ""} onChange={e => change({ ...amounts, [o.part]: e.target.valueAsNumber })} />
      </label>)}
      <Button type="submit" size="sm">Save usable quantities</Button>
    </form>}
  </>;
}

export function PlateHistory({ model, orgId, editor, build, attempts }: {
  model: string; orgId: string; editor: Editor; build: Build; attempts: Attempt[];
}) {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [id, newId] = useState("");
  const [fileId, select] = useState("");
  const [copies, setCopies] = useState(1);
  const [plate, setPlate] = useState("");
  const [batchId, batch] = useState("");
  const [outputs, setOutputs] = useState<Record<string, number>>({});
  const [duplicate, allow] = useState(false);
  const batches = useQuery({ queryKey: ["print-batches", orgId], queryFn: api.listPrintBatches, enabled: adding });
  const queue = useQuery({ queryKey: ["print-queue", orgId], queryFn: api.listPrintQueue, enabled: adding, staleTime: 0 });
  const save = useMutation({
    mutationFn: async (input: QueueBuild | Outcome | { start: string }) => {
      if ("start" in input) await api.updatePrintQueueItem(input.start, { status: "printing", expectedStatus: "queued" });
      else if ("attemptId" in input) await api.buildOutcome(model, build.id, input);
      else await api.queueBuild(model, build.id, input);
    },
    onSuccess: async () => {
      setAdding(false);
      await Promise.all([client.invalidateQueries({ queryKey: ["guide", orgId, model] }),
        client.invalidateQueries({ queryKey: ["recent-builds", orgId] }),
        client.invalidateQueries({ queryKey: ["print-queue", orgId] })]);
    },
  });
  const plan = countedPlan(withHardware(editor.plan, editor.held ?? []), attempts);
  const states = resolvePlan(plan, editor.data.files);
  const parts = plan.requirements.filter(row => row.kind === "part" && row.status !== "skip" && states.get(row.id)?.applies !== "no");
  const eligible = parts.filter(r => !states.get(r.id)!.issues.length && states.get(r.id)!.applies === "yes");
  const selected = eligible.filter(r => r.fileId === fileId);
  const choices = editor.data.files.filter(f => eligible.some(row => row.fileId === f.id));
  const pending = queue.data?.items.filter(row => row.fileEntryId === fileId && ["queued", "printing"].includes(row.status))
    .reduce((total, row) => total + row.quantity, 0) ?? 0;
  const busy = save.isPending || editor.disabled;
  const totals = materialTotals(attempts);
  const included = selected.filter(r => outputs[r.id]);
  if (!attempts.length && !parts.length) return null;
  return <section className="grid min-w-0 gap-2 text-sm" id="plate-history">
    <h3 className="font-semibold">Print queue and plate history</h3>
    <BuildCosts totals={totals} />
    {save.error && <p role="alert">{save.error.message}</p>}
    {parts.map(row => {
      const state = states.get(row.id)!;
      const queued = attempts.reduce((sum, attempt) => {
        const output = matchesOutput(row, attempt);
        return output && attempt.status === "queued" ? sum + output.quantity * attempt.copies : sum;
      }, 0);
      return <p key={row.id}>{row.name} · {row.have}/{state.quantity} on hand · {queued} queued
        {state.issues.length > 0 && " · " + state.issues.join(", ")}</p>;
    })}
    {!adding && !editor.disabled && <Button variant="outline" disabled={!eligible.length || busy} onClick={() => {
      newId(crypto.randomUUID()); setAdding(true); select(""); setOutputs({}); setPlate(""); batch(""); setCopies(1); allow(false);
    }}>Plan a plate</Button>}
    {adding && <form className={card} onSubmit={event => {
      event.preventDefault();
      if (!included.length || !plate.trim() || (pending && !duplicate)) return;
      save.mutate({ id, revision: build.revision, fileId, copies, batchId: batchId || undefined, plate, duplicate,
        outputs: included.map(row => ({ part: row.id, quantity: outputs[row.id]! })) });
    }}>
      <Choice label="File to queue" value={fileId} empty="Choose a file" options={choices.map(f => [f.id, f.path || f.filename])}
        onChange={file => { select(file); allow(false); setOutputs({}); }} />
      <label>Plate name or number<input required maxLength={120} className={field} value={plate} onChange={e => setPlate(e.target.value)} /></label>
      <Choice label="Batch" value={batchId} empty="No batch" options={(batches.data?.items ?? []).map(b => [b.id, b.name])} onChange={batch} />
      <label>Copies of this plate<input type="number" required min="1" max="10000" className={field} value={copies || ""}
        onChange={e => setCopies(Number(e.target.value))} /></label>
      <p>Enter quantities per plate. Leave a part blank to exclude it.</p>
      {selected.map(row => <label key={row.id}>{row.name} · {Math.max(0, states.get(row.id)!.quantity - row.have)} remaining
        <input type="number" className={field} min="1" max={Math.floor(10000 / (copies || 1))}
          value={outputs[row.id] || ""} onChange={e => setOutputs({ ...outputs, [row.id]: Number(e.target.value) })} />
      </label>)}
      {pending > 0 && <label><input type="checkbox" checked={duplicate} onChange={e => allow(e.target.checked)} /> This file has {pending} copies in the queue. Add more anyway.</label>}
      {included.map(row => <p key={row.id}>{row.name} · {copies * outputs[row.id]!} total
        {copies * outputs[row.id]! + row.have > states.get(row.id)!.quantity && " · More than required"}</p>)}
      {queue.error && <p role="alert">Cannot read the queue.</p>}
      <p className="text-xs">This adds a queue entry only. It cannot start a printer.</p>
      <Button type="submit" disabled={busy || !queue.data || !!queue.error || !included.length || (pending > 0 && !duplicate)}>Add to queue</Button>
      <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
    </form>}
    {[...attempts].reverse().map(row => <article className={card} key={row.id} id={"attempt-" + row.id}>
      <p className="font-medium">{row.plate} · Attempt {row.number} · {row.status === "printing" ? "Last seen printing · outcome unknown" : row.status}</p>
      <p className="text-xs text-muted-foreground">{new Date(row.updatedAt).toLocaleString()} · {row.copies} plate copies</p>
      {row.outputs.map(o => <p key={o.part}>{o.name} {o.revision} · {o.quantity * row.copies} planned
        {row.status === "done" && " · " + o.quantity * row.copies + " usable"}
        {row.status === "failed" && " · 0 usable"}
        {row.status === "partial" && " · " + row.usable.find(u => u.part === o.part)?.quantity + " usable"}</p>)}
      {hasOutcome(row) && <AttemptMaterials row={row} model={model} orgId={orgId} disabled={busy} currency={totals.currency} />}
      {!busy && row.status === "queued" && <Button size="sm" variant="outline"
        onClick={() => save.mutate({ start: row.queueId })}>Mark as printing</Button>}
      {!busy && (row.status === "printing" || row.status === "unknown") && <Resolve row={row} record={save.mutate} />}
    </article>)}
  </section>;
}
