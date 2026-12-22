import { useState } from "react";
import { PlateTimeline } from "./PlateTimeline.js";
import { PreparePlate } from "./PreparePlate.js";
import type { PlateRecord, SlicerId } from "@enmesh/shared";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge, Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input,
} from "@enmesh/ui";
import { Download, GripVertical, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { PRINT_QUEUE_TRANSITIONS, type PrintQueueStatus } from "@enmesh/shared";
import { api, type PrintBatchDto, type QueueItemDto } from "../../lib/api.js";
import { DispatchDialog, DispatchDetails, isUnresolved } from "./DispatchDialog.js";
import { PrinterFleet } from "./PrinterFleet.js";
import { QueueItemDialog } from "./QueueItemDialog.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";
import { QUEUE_STATUS_LABELS, queueItemName } from "./checklist.js";

const lanes = [
  { status: "queued", border: "border-t-border" },
  { status: "printing", border: "border-t-primary" },
  { status: "done", border: "border-t-emerald-500" },
  { status: "failed", border: "border-t-destructive" },
] as const;

const moveLabels: Record<PrintQueueStatus, string> = {
  queued: "Requeue", printing: "Mark printing", done: "Mark done", failed: "Mark failed",
};

function BatchEditor({
  batch, onSave, onClose, pending, error,
}: {
  batch: PrintBatchDto | null;
  onSave: (name: string) => void;
  onClose: () => void;
  pending: boolean;
  error?: Error | null;
}) {
  const [name, setName] = useState(batch?.name ?? "");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent>
        <DialogTitle>{batch ? "Rename batch" : "New batch"}</DialogTitle>
        <DialogDescription>Group the models for one build or print session.</DialogDescription>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); onSave(name); }}>
          <label className="block space-y-1 text-sm">Batch name
            <Input value={name} required maxLength={120} onChange={(event) => setName(event.target.value)} />
          </label>
          {error && <p role="alert" className="text-xs text-destructive">{error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending || !name.trim()}>{batch ? "Save changes" : "Create batch"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PrintQueueView({
  orgId, canWrite, onShowFilaments, onBack, onWorkshop, studio = null, defaultSlicer = "orcaslicer",
}: { orgId: string; studio?: string | null; defaultSlicer?: SlicerId; canWrite: boolean; onShowFilaments: () => void; onBack: () => void; onWorkshop?: () => void }) {
  const client = useQueryClient();
  const queue = useQuery({
    queryKey: ["print-queue", orgId], queryFn: api.listPrintQueue, refetchOnMount: "always",
    refetchInterval: q => q.state.data?.items.some(item => item.dispatchState === "sending" && !item.dispatchRecoverable) ? 5000 : false,
  });
  const [prepare, setPrepare] = useState<{ item: QueueItemDto; initial?: PlateRecord }>();
  const board = useQuery({ queryKey: ["plate-plans", orgId], queryFn: api.plateBoard, refetchInterval: 30_000, refetchOnMount: "always" });
  const workshop = useQuery({ queryKey: ["workshop", orgId], queryFn: api.workshop,
    enabled: !!prepare || !!board.data?.items.length, refetchInterval: 30_000 });
  const directory = useQuery({ queryKey: ["printers", orgId], queryFn: api.listPrinters, refetchOnMount: "always" });
  const printers = directory.isError ? [] : directory.data?.items.filter(item =>
    item.dispatchOrigin && item.control?.allowed.includes("upload")) ?? [];
  const [dispatch, setDispatch] = useState<QueueItemDto | null>(null);
  const batches = useQuery({ queryKey: ["print-batches", orgId], queryFn: api.listPrintBatches });
  const [batchFilter, setBatchFilter] = useState("all");
  const [dragId, setDragId] = useState<string | null>(null);
  const [editor, setEditor] = useState<QueueItemDto | "new" | null>(null);
  const [editBatch, setEditBatch] = useState<PrintBatchDto | "new" | null>(null);
  const [remove, setRemove] = useState<{ kind: "item" | "batch"; id: string; name: string } | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: ["print-queue", orgId] });
  const refreshBatches = () => client.invalidateQueries({ queryKey: ["print-batches", orgId] });
  const move = useMutation({
    mutationFn: ({ item, status }: { item: QueueItemDto; status: PrintQueueStatus }) =>
      api.updatePrintQueueItem(item.id, { status, expectedStatus: item.status }),
    onSettled: refresh,
  });
  const saveBatch = useMutation({
    mutationFn: (name: string) => editBatch && editBatch !== "new"
      ? api.updatePrintBatch(editBatch.id, { name })
      : api.createPrintBatch({ name }),
    onSuccess: async (batch) => {
      await refreshBatches();
      setBatchFilter(batch.id);
      setEditBatch(null);
    },
  });
  const deleteRecord = useMutation({
    mutationFn: (record: NonNullable<typeof remove>) => record.kind === "batch"
      ? api.deletePrintBatch(record.id) : api.deletePrintQueueItem(record.id),
    onSuccess: async (_data, record) => {
      if (record.kind === "batch") {
        setBatchFilter("all");
        await refreshBatches();
      }
      await refresh();
      setRemove(null);
    },
  });

  const batchNames = new Map(batches.data?.items.map(batch => [batch.id, batch.name]));
  const selectedBatch = batches.data?.items.find(batch => batch.id === batchFilter);
  const items = (queue.data?.items ?? []).filter(item =>
    batchFilter === "all" || (item.batchId ?? "none") === batchFilter,
  );
  const dragged = dragId ? items.find(item => item.id === dragId) : undefined;
  const exportTitle = selectedBatch?.name ?? (batchFilter === "none" ? "Unbatched" : "All batches");
  const checklist = createPortal(
    <section className="queue-checklist" aria-hidden="true">
      <h1>Print checklist</h1>
      <p>{exportTitle}</p>
      <table>
        <thead><tr><th>Check</th><th>Model</th><th>Batch</th><th>Status</th><th>Quantity</th><th>Filament</th><th>Notes</th></tr></thead>
        <tbody>{items.map(item => (
          <tr key={item.id}>
            <td>{item.status === "done" ? "Done" : "□"}</td>
            <td>{queueItemName(item)}</td>
            <td>{batchNames.get(item.batchId ?? "") ?? "Unbatched"}</td>
            <td>{QUEUE_STATUS_LABELS[item.status]}</td>
            <td>{item.completedCount} / {item.quantity}</td>
            <td>{[item.filamentMaterial, item.filamentName].filter(Boolean).join(" ")}</td>
            <td>{item.notes}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>,
    document.body,
  );

  return (
    <main className="min-w-0 flex-1 overflow-y-auto px-4 py-5 lg:px-7">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <Button variant="ghost" size="sm" className="mb-2 -ml-2 md:hidden" onClick={onBack}>Back to catalog</Button>
          <h1 className="text-xl font-semibold tracking-tight">Print Queue</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {onWorkshop && <Button size="sm" variant="outline" onClick={onWorkshop}>Workshop</Button>}
          <Button size="sm" variant="outline" onClick={onShowFilaments}>Filament Library</Button>
          {canWrite && <Button size="sm" onClick={() => setEditor("new")}><Plus className="size-4" /> Add model</Button>}
        </div>
      </header>

      <PrinterFleet orgId={orgId} />
      {board.isError && <p role="alert" className="mt-3 text-sm">Unable to refresh plate plans. Check your connection.</p>}
      {board.data && <PlateTimeline orgId={orgId} canWrite={canWrite} rows={board.data.items} queue={queue.data?.items ?? []}
        printers={workshop.data?.printers ?? []} open={(item, initial) => setPrepare({ item, initial })} />}

      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44">
            <PrintSelect label="Filter by batch" value={batchFilter} onChange={setBatchFilter} options={[
              { value: "all", label: "All batches" },
              { value: "none", label: "Unbatched" },
              ...(batches.data?.items ?? []).map(batch => ({ value: batch.id, label: batch.name })),
            ]} />
          </div>
          {canWrite && <>
            <Button variant="ghost" size="sm" onClick={() => { saveBatch.reset(); setEditBatch("new"); }}>New batch</Button>
            {selectedBatch && <>
              <Button variant="ghost" size="icon" aria-label="Rename batch" onClick={() => { saveBatch.reset(); setEditBatch(selectedBatch); }}>
                <Pencil className="size-4" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Remove batch" onClick={() => {
                deleteRecord.reset(); setRemove({ kind: "batch", id: selectedBatch.id, name: selectedBatch.name });
              }}><Trash2 className="size-4" /></Button>
            </>}
          </>}
        </div>
        <div className="flex flex-wrap gap-2">
          {items.length > 0 && !batches.isError ? (
            <a href={api.printQueueCsvUrl(orgId, batchFilter)} download="print-checklist.csv"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
              <Download className="size-4" aria-hidden="true" /> Export CSV
            </a>
          ) : <Button variant="outline" size="sm" disabled><Download className="size-4" /> Export CSV</Button>}
          <Button variant="outline" size="sm" disabled={!items.length || Boolean(batches.isError)}
            onClick={() => window.print()}><Printer className="size-4" /> Print / Save PDF</Button>
        </div>
      </div>

      {(queue.isError || batches.isError || move.error) && <p role="alert" className="mb-3 text-sm text-destructive">
        {move.error?.message ?? "Could not load the Print Queue."}
      </p>}
      {queue.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading queue…</p> : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {lanes.map(({ status, border }) => {
            const queueItems = items.filter((item) => item.status === status);
            const groups = new Map<string | null, QueueItemDto[]>();
            for (const item of queueItems) {
              const group = groups.get(item.batchId) ?? [];
              group.push(item);
              groups.set(item.batchId, group);
            }
            const canDrop = canWrite && !!dragged && PRINT_QUEUE_TRANSITIONS[dragged.status]?.includes(status);
            return (
              <section key={status} aria-label={QUEUE_STATUS_LABELS[status]}
                className={`min-h-40 min-w-0 rounded-lg border border-t-2 bg-card/65 ${border} ${canDrop ? "ring-1 ring-primary" : ""}`}
                onDragOver={(event) => { if (canDrop) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (canDrop && dragged && !move.isPending) move.mutate({ item: dragged, status });
                  setDragId(null);
                }}>
                <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
                  <h2 className="text-sm font-semibold">{QUEUE_STATUS_LABELS[status]}</h2>
                  <span className="font-mono text-xs text-muted-foreground">{queueItems.length}</span>
                </header>
                {groups.size === 0 && <p className="px-3 py-4 text-xs text-muted-foreground">
                  {status === "queued" && batchFilter === "all" ? "Add a model to plan your next print." : "No items."}
                </p>}
                {[...groups].map(([batchId, models]) => (
                  <div key={batchId ?? "none"} className="space-y-2 p-2.5">
                    {batchFilter === "all" && <h3 className="px-0.5 text-xs font-medium text-muted-foreground">
                      {batchNames.get(batchId ?? "") ?? "Unbatched"}
                    </h3>}
                    {models.map(item => (
                      <article key={item.id} draggable={canWrite && !isUnresolved(item) && !move.isPending}
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/plain", item.id);
                          event.dataTransfer.effectAllowed = "move";
                          setDragId(item.id);
                        }} onDragEnd={() => setDragId(null)}
                        className="space-y-2 rounded-lg border border-border bg-background p-2.5">
                        <div className="flex min-w-0 items-start gap-1.5">
                          {canWrite && !isUnresolved(item) && <GripVertical className="mt-0.5 size-3.5 shrink-0 cursor-grab text-muted-foreground" aria-hidden="true" />}
                          <h4 className="min-w-0 flex-1 break-words text-sm font-medium">{queueItemName(item)}</h4>
                          <Badge tone="neutral">{item.completedCount}/{item.quantity}</Badge>
                        </div>
                        {item.filamentName && <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="size-3 shrink-0 rounded-full border border-border" style={{ background: item.filamentColor ?? undefined }} />
                          {item.filamentMaterial} {item.filamentName}
                        </p>}
                        {item.partial && <p className="text-xs text-amber-700 dark:text-amber-300">Partial plate · usable {item.partial}</p>}
                        {item.notes && <p className="break-words text-xs text-muted-foreground">{item.notes}</p>}
                        <DispatchDetails item={item} canResolve={!!directory.data?.setup?.canResolveDispatch}
                          onResolve={() => setDispatch(item)} />
                        {canWrite && !isUnresolved(item) && <div className="flex flex-wrap items-center gap-1">
                          {(item.fileEntryId || item.modelSetId) && <Button size="sm" variant="outline" disabled={!board.data}
                            onClick={() => setPrepare({ item })}>Prepare</Button>}
                          {status === "queued" && item.dispatchSha256 && item.quantity === 1 && item.completedCount === 0 && printers.length > 0 &&
                            <Button size="sm" onClick={() => setDispatch(item)}>Send to printer…</Button>}
                          {PRINT_QUEUE_TRANSITIONS[status].map(next => (
                            <Button variant="outline" size="sm" key={next} disabled={move.isPending}
                              onClick={() => move.mutate({ item, status: next })}>{moveLabels[next]}</Button>
                          ))}
                          <Button variant="ghost" size="sm" onClick={() => setEditor(item)}>Edit</Button>
                          <Button variant="ghost" size="icon" aria-label={`Remove ${queueItemName(item)} from queue`}
                            onClick={() => { deleteRecord.reset(); setRemove({ kind: "item", id: item.id, name: queueItemName(item) }); }}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>}
                      </article>
                    ))}
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      )}
      {checklist}
      {prepare && board.data && <PreparePlate orgId={orgId} studio={studio} defaultSlicer={defaultSlicer}
        queue={queue.data?.items ?? []} item={queue.data?.items.find(q => q.id === prepare.item.id) ?? prepare.item}
        board={board.data} initial={prepare.initial} printers={workshop.data?.printers ?? []} close={() => setPrepare(undefined)} />}
      {dispatch && <DispatchDialog key={orgId} item={dispatch} orgId={orgId} printers={printers} onClose={() => setDispatch(null)} />}
      {editor && <QueueItemDialog orgId={orgId} item={editor === "new" ? undefined : editor}
        initialBatchId={selectedBatch?.id} onClose={() => setEditor(null)} />}
      {editBatch && <BatchEditor batch={editBatch === "new" ? null : editBatch}
        onSave={name => saveBatch.mutate(name)} onClose={() => setEditBatch(null)}
        pending={saveBatch.isPending} error={saveBatch.error} />}
      {remove && <RemovePrintRecord title={`Remove ${remove.name}?`}
        description={remove.kind === "batch" ? "Its items move to Unbatched." : "This removes the item from the queue."}
        pending={deleteRecord.isPending} error={deleteRecord.error?.message} onClose={() => setRemove(null)}
        onRemove={() => deleteRecord.mutate(remove)} />}
    </main>
  );
}
