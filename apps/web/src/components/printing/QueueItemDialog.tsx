import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { api, type PrintTarget, type QueueItemDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

export type QueueSource = PrintTarget & { name: string };

export function QueueItemDialog({
  orgId, source, item, initialBatchId, onClose,
}: {
  orgId: string;
  source?: QueueSource;
  item?: QueueItemDto;
  initialBatchId?: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState<"file" | "model">("file");
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [batchId, setBatchId] = useState(item?.batchId ?? initialBatchId ?? "none");
  const [filamentId, setFilamentId] = useState(item?.filamentId ?? "none");
  const [quantity, setQuantity] = useState(item?.quantity ?? 1);
  const [completedCount, setCompletedCount] = useState(item?.completedCount ?? 0);
  const [notes, setNotes] = useState(item?.notes ?? "");
  const batches = useQuery({ queryKey: ["print-batches", orgId], queryFn: api.listPrintBatches });
  const filaments = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments });
  const choices = useQuery({
    queryKey: ["print-sources", orgId, kind, query],
    enabled: !source && !item,
    queryFn: async () => kind === "file"
      ? (await api.listFiles({ q: query })).items.map(file => ({ value: file.id, label: file.filename }))
      : (await api.listModelSets({ q: query })).items.map(model => ({ value: model.id, label: model.name })),
  });

  const save = useMutation({
    mutationFn: () => {
      const fields = {
        quantity, notes: notes.trim() || null,
        batchId: batchId === "none" ? null : batchId,
        filamentId: filamentId === "none" ? null : filamentId,
      };
      if (item) {
        return api.updatePrintQueueItem(item.id, {
          ...fields, completedCount, expectedStatus: item.status,
        });
      }
      const selected = source
        ? { fileEntryId: source.fileEntryId, modelSetId: source.modelSetId }
        : kind === "file" ? { fileEntryId: target } : { modelSetId: target };
      return api.addToPrintQueue({ ...fields, ...selected });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["print-queue", orgId] });
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent>
        <DialogTitle>{item ? "Edit queue item" : "Add to Print Queue"}</DialogTitle>
        <DialogDescription>
          {source?.name ?? item?.modelName ?? item?.filename ?? "Choose a model and set the planned quantity."}
        </DialogDescription>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          {!source && !item && (
            <div className="space-y-2">
              <PrintSelect label="Source type" value={kind} options={[
                { value: "file", label: "Catalog file" }, { value: "model", label: "Model Set" },
              ]} onChange={(value) => { setKind(value === "file" ? "file" : "model"); setTarget(""); }} />
              <Input aria-label="Find a model" placeholder="Find a model" value={query}
                onChange={(event) => { setQuery(event.target.value); setTarget(""); }} />
              <PrintSelect label="Choose a model" value={target} options={choices.data ?? []}
                onChange={setTarget} disabled={choices.isLoading || !choices.data?.length} />
              {choices.isError && <p role="alert" className="text-xs text-destructive">Could not load models.</p>}
              {choices.isSuccess && !choices.data.length && <p className="text-xs text-muted-foreground">No models found.</p>}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><span className="text-xs">Batch</span>
              <PrintSelect label="Batch" value={batchId} onChange={setBatchId} options={[
                { value: "none", label: "Unbatched" },
                ...(batches.data?.items ?? []).map(batch => ({ value: batch.id, label: batch.name })),
              ]} />
            </div>
            <div className="space-y-1"><span className="text-xs">Filament</span>
              <PrintSelect label="Filament" value={filamentId} onChange={setFilamentId} options={[
                { value: "none", label: "No filament selected" },
                ...(filaments.data?.items ?? []).map(spool => ({
                  value: spool.id, label: `${spool.brand} ${spool.material} ${spool.colorName}`,
                })),
              ]} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">Quantity
              <Input type="number" min="1" max="10000" required value={Number.isNaN(quantity) ? "" : quantity}
                onChange={(event) => setQuantity(event.target.valueAsNumber)} />
            </label>
            {item && item.status !== "done" && <label className="space-y-1 text-xs">Completed units
              <Input type="number" min="0" max={quantity || 10000} required value={Number.isNaN(completedCount) ? "" : completedCount}
                onChange={(event) => setCompletedCount(event.target.valueAsNumber)} />
            </label>}
          </div>
          <label className="block space-y-1 text-xs">Notes
            <Input value={notes} maxLength={2000} onChange={(event) => setNotes(event.target.value)} />
          </label>
          {save.error && <p role="alert" className="text-xs text-destructive">{save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || !(source || item || target)}>
              {item ? "Save changes" : "Add to queue"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
