import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input, Textarea } from "@enmesh/ui";
import type { CreatePrintRun, PrintStats, UpdatePrintRun } from "@enmesh/shared";
import { api, type PrintRunDto, type PrintTarget } from "../../lib/api.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";

const outcomes = [
  { value: "succeeded", label: "Succeeded" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Canceled" },
];

function failureText(stats: PrintStats) {
  const attempts = stats.succeeded + stats.failed;
  if (!attempts) return "No completed attempts";
  return `${stats.failed} of ${attempts} failed (${Math.round(100 * stats.failed / attempts)}%)`;
}

function RunEditor({ orgId, run, target, onClose }: {
  orgId: string; run?: PrintRunDto; target: PrintTarget; onClose: () => void;
}) {
  const client = useQueryClient();
  const [status, setStatus] = useState<CreatePrintRun["status"]>(run?.status ?? "succeeded");
  const [minutes, setMinutes] = useState(run?.durationSeconds == null ? "" : String(run.durationSeconds / 60));
  const [weight, setWeight] = useState(run?.filamentGrams?.toString() ?? "");
  const [filamentId, setFilamentId] = useState(run?.filamentId ?? "none");
  const [printerName, setPrinterName] = useState(run?.printerName ?? "");
  const [notes, setNotes] = useState(run?.notes ?? "");
  const filaments = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments });
  const save = useMutation({
    mutationFn: () => {
      const input: UpdatePrintRun = {
        status, filamentGrams: weight ? Number(weight) : null,
        durationSeconds: minutes ? Math.round(60 * Number(minutes)) : null,
        filamentId: filamentId === "none" ? null : filamentId,
        printerName: printerName.trim() || null, notes: notes.trim() || null,
      };
      return run ? api.updatePrintRun(run.id, input) : api.recordPrintRun({ ...target, ...input, status });
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["print-runs", orgId] }),
        client.invalidateQueries({ queryKey: ["model-sets", orgId] }),
      ]);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent>
        <DialogTitle>{run ? "Edit print run" : "Log print run"}</DialogTitle>
        <DialogDescription>Record the result and any settings that help the next print.</DialogDescription>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
          <PrintSelect label="Result" options={outcomes} value={status}
            onChange={value => setStatus(value as CreatePrintRun["status"])} />
          <label className="block space-y-1 text-xs">Printer
            <Input value={printerName} maxLength={120} onChange={event => setPrinterName(event.target.value)} />
          </label>
          <PrintSelect label="Filament used" value={filamentId} onChange={setFilamentId} options={[
            { value: "none", label: "No spool selected" },
            ...(filaments.data?.items ?? []).map(spool => ({
              value: spool.id, label: `${spool.brand} ${spool.material} ${spool.colorName}`,
            })),
          ]} />
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs">Duration (minutes)
              <Input type="number" min="0" max="525600" step="any" value={minutes} onChange={event => setMinutes(event.target.value)} />
            </label>
            <label className="space-y-1 text-xs">Filament used (g)
              <Input type="number" min="0" max="100000" step="any" value={weight} onChange={event => setWeight(event.target.value)} />
            </label>
          </div>
          <label className="block space-y-1 text-xs">Notes
            <Textarea maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} />
          </label>
          {save.error && <p role="alert" className="text-xs text-destructive">{save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{run ? "Save changes" : "Log print run"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PrintHistory({ orgId, target, stats, canWrite }: {
  orgId: string; target: PrintTarget; stats?: PrintStats; canWrite: boolean;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [editor, setEditor] = useState<PrintRunDto | "new" | null>(null);
  const [remove, setRemove] = useState<PrintRunDto | null>(null);
  const query = useQuery({
    queryKey: ["print-runs", orgId, target, offset],
    queryFn: () => api.listPrintRuns(target, offset),
    enabled: open,
  });
  const deleteRun = useMutation({
    mutationFn: (id: string) => api.deletePrintRun(id),
    onSuccess: async () => {
      setOffset(0);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["print-runs", orgId] }),
        client.invalidateQueries({ queryKey: ["model-sets", orgId] }),
      ]);
      setRemove(null);
    },
  });
  const printStats = query.data?.stats ?? stats;

  return (
    <div className="border-t border-border pt-2">
      <details onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer rounded text-xs font-medium focus-visible:outline-ring">
          Print History {printStats && <span className="ml-1 text-muted-foreground">{failureText(printStats)}</span>}
        </summary>
        <div className="space-y-2 pt-2">
          {canWrite && <Button variant="outline" size="sm" onClick={() => setEditor("new")}>Log print run</Button>}
          {query.isLoading && <p role="status" className="text-xs text-muted-foreground">Loading print history…</p>}
          {query.isError && <p role="alert" className="text-xs text-destructive">Could not load print history.</p>}
          {query.isSuccess && !query.data.items.length && <p className="text-xs text-muted-foreground">No print runs recorded.</p>}
          <ul className="divide-y divide-border">
            {query.data?.items.map(run => (
              <li key={run.id} className="space-y-1 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={run.status === "succeeded" ? "success" : run.status === "failed" ? "danger" : "neutral"}>
                    {outcomes.find(outcome => outcome.value === run.status)?.label ?? run.status}
                  </Badge>
                  <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleDateString()}</time>
                </div>
                <p className="text-muted-foreground">{[
                  run.printerName, run.filamentName, run.durationSeconds == null ? null : `${Math.round(run.durationSeconds / 60)} min`,
                  run.filamentGrams == null ? null : `${run.filamentGrams} g`,
                ].filter(Boolean).join(" / ")}</p>
                {run.notes && <p className="break-words">{run.notes}</p>}
                {canWrite && <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditor(run)}>Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => { deleteRun.reset(); setRemove(run); }}>Remove</Button>
                </div>}
              </li>
            ))}
          </ul>
          {query.data && (offset > 0 || offset + query.data.limit < query.data.stats.total) && (
            <div className="flex gap-1">
              <Button variant="outline" size="sm" disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - query.data.limit))}>Previous</Button>
              <Button variant="outline" size="sm" disabled={offset + query.data.limit >= query.data.stats.total}
                onClick={() => setOffset(offset + query.data.limit)}>Next</Button>
            </div>
          )}
        </div>
      </details>
      {editor && <RunEditor orgId={orgId} target={target} run={editor === "new" ? undefined : editor} onClose={() => setEditor(null)} />}
      {remove && <RemovePrintRecord title="Remove this print run?" description="This entry will no longer count toward print statistics."
        pending={deleteRun.isPending} error={deleteRun.error?.message} onClose={() => setRemove(null)}
        onRemove={() => deleteRun.mutate(remove.id)} />}
    </div>
  );
}
