import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import type { FilamentInput, PlateMetadata } from "@enmesh/shared";
import { Plus, CircleDot } from "lucide-react";
import { api, type FilamentDto } from "../../lib/api.js";
import { PrinterFleet } from "./PrinterFleet.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";

function FilamentEditor({
  spool, pending, error, onSave, onClose,
}: {
  spool?: FilamentDto;
  pending: boolean;
  error?: Error | null;
  onSave: (input: FilamentInput) => void;
  onClose: () => void;
}) {
  const [brand, setBrand] = useState(spool?.brand ?? "");
  const [material, setMaterial] = useState(spool?.material ?? "");
  const [colorName, setColorName] = useState(spool?.colorName ?? "");
  const [colorHex, setColorHex] = useState(spool?.colorHex ?? "#0f766e");
  const [weight, setWeight] = useState(spool?.remainingGrams?.toString() ?? "");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent className="max-h-[90vh] space-y-4 overflow-y-auto p-5">
        <DialogTitle className="pr-10">{spool ? "Edit filament" : "Add filament"}</DialogTitle>
        <DialogDescription>Record the spool material, color, and remaining weight.</DialogDescription>
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          onSave({ brand, material, colorName, colorHex, remainingGrams: weight ? Number(weight) : null });
        }}>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">Material
              <Input required maxLength={50} value={material} onChange={(event) => setMaterial(event.target.value)} />
            </label>
            <label className="space-y-1 text-xs">Brand
              <Input required maxLength={100} value={brand} onChange={(event) => setBrand(event.target.value)} />
            </label>
            <label className="space-y-1 text-xs">Color name
              <Input required maxLength={100} value={colorName} onChange={(event) => setColorName(event.target.value)} />
            </label>
            <label className="space-y-1 text-xs">Color hex
              <div className="flex gap-1.5">
                <input type="color" aria-label="Pick a color" className="h-9 w-9 shrink-0 bg-transparent"
                  value={/^#[0-9a-f]{6}$/i.test(colorHex) ? colorHex : "#000000"} onChange={(event) => setColorHex(event.target.value)} />
                <Input aria-label="Color hex" required pattern="#[0-9a-fA-F]{6}" maxLength={7} value={colorHex} onChange={(event) => setColorHex(event.target.value)} />
              </div>
            </label>
          </div>
          <label className="block space-y-1 text-xs">Remaining weight (g)
            <Input type="number" min="0" max="100000" step="any" value={weight} onChange={(event) => setWeight(event.target.value)} />
          </label>
          {error && <p role="alert" className="text-xs text-destructive">{error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>{spool ? "Save changes" : "Add filament"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FilamentLibrary({
  orgId, canWrite, onShowQueue,
}: { orgId: string; canWrite: boolean; onShowQueue: () => void }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments });
  const [editor, setEditor] = useState<FilamentDto | "new" | null>(null);
  const [remove, setRemove] = useState<FilamentDto | null>(null);
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ["filaments", orgId] }),
    client.invalidateQueries({ queryKey: ["plate-filaments", orgId] }),
    client.invalidateQueries({ queryKey: ["print-queue", orgId] }),
    client.invalidateQueries({ queryKey: ["print-runs", orgId] }),
  ]);
  const save = useMutation({
    mutationFn: (input: FilamentInput) => editor && editor !== "new"
      ? api.updateFilament(editor.id, input) : api.createFilament(input),
    onSuccess: async () => { await refresh(); setEditor(null); },
  });
  const deletion = useMutation({
    mutationFn: (id: string) => api.deleteFilament(id),
    onSuccess: async () => { await refresh(); setRemove(null); },
  });

  return (
    <main className="min-w-0 flex-1 overflow-y-auto px-4 py-5 lg:px-7">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <h1 className="text-xl font-semibold tracking-tight">Filament Library</h1>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onShowQueue}>Print Queue</Button>
          {canWrite && <Button size="sm" onClick={() => { save.reset(); setEditor("new"); }}><Plus className="size-4" /> Add filament</Button>}
        </div>
      </header>
      <PrinterFleet orgId={orgId} inventory />
      {query.isPending && <p role="status" className="py-4 text-sm text-muted-foreground">Loading filaments…</p>}
      {query.isError && <p role="alert" className="py-4 text-sm text-destructive">Could not load the Filament Library.</p>}
      {query.isSuccess && !query.data.items.length && (
        <p className="flex gap-2 py-4 text-sm text-muted-foreground"><CircleDot className="size-4" /> No filaments recorded.</p>
      )}
      <ul className="divide-y divide-border" aria-label="Filaments">
        {query.data?.items.map(spool => (
          <li key={spool.id} className="flex flex-wrap items-center gap-3 py-3">
            <span className="size-8 shrink-0 rounded-full border border-border" style={{ backgroundColor: spool.colorHex }} />
            <div className="min-w-32 flex-1">
              <h2 className="break-words text-sm font-medium">{spool.colorName}</h2>
              <p className="text-xs text-muted-foreground">{spool.brand} {spool.material}</p>
              {spool.spoolmanId != null && <p className="text-xs text-muted-foreground">
                {spool.inventoryProvider === "filaman" ? "FilaMan" : "Spoolman"} #{spool.spoolmanId}{spool.spoolmanMissing && " · Missing from the latest sync"}
              </p>}
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              {spool.remainingGrams === null ? "Weight unknown" : `${spool.remainingGrams} g remaining`}
            </span>
            {canWrite && <div className="flex gap-1">
              {spool.spoolmanId == null && <Button variant="ghost" size="sm" onClick={() => { save.reset(); setEditor(spool); }}>Edit</Button>}
              <Button variant="ghost" size="sm" onClick={() => { deletion.reset(); setRemove(spool); }}>Remove</Button>
            </div>}
          </li>
        ))}
      </ul>
      {editor && <FilamentEditor spool={editor === "new" ? undefined : editor} pending={save.isPending} error={save.error}
        onSave={input => save.mutate(input)} onClose={() => setEditor(null)} />}
      {remove && <RemovePrintRecord title={`Remove ${remove.colorName}?`}
        description="This removes the spool from the library and clears its plate and queue assignments."
        pending={deletion.isPending} error={deletion.error?.message} onClose={() => setRemove(null)}
        onRemove={() => deletion.mutate(remove.id)} />}
    </main>
  );
}

export function PlateFilamentAssignments({
  orgId, fileId, plates, canWrite, onShowLibrary,
}: { orgId: string; fileId: string; plates: PlateMetadata[]; canWrite: boolean; onShowLibrary: () => void }) {
  const client = useQueryClient();
  const assignments = useQuery({
    queryKey: ["plate-filaments", orgId, fileId], queryFn: () => api.listPlateFilaments(fileId),
  });
  const spools = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments });
  const assign = useMutation({
    mutationFn: ({ plateIndex, slotIndex, filamentId }: { plateIndex: number; slotIndex: number; filamentId: string }) =>
      api.setPlateFilament(fileId, plateIndex, slotIndex, filamentId === "none" ? null : filamentId),
    onSuccess: () => client.invalidateQueries({ queryKey: ["plate-filaments", orgId, fileId] }),
  });
  const entries = plates.filter(plate => plate.filamentColors?.length);
  if (!entries.length) return null;
  const options = (spools.data?.items ?? []).map(spool => ({
    value: spool.id, label: `${spool.brand} ${spool.material} ${spool.colorName}`,
  }));
  return (
    <section className="space-y-2 border-t border-border pt-3" aria-label="Filament slots">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold">Filament slots</h3>
        <Button variant="ghost" size="sm" onClick={onShowLibrary}>Filament Library</Button>
      </div>
      {entries.map((plate) => (
        <div key={plate.index} className="space-y-1">
          <h4 className="text-xs text-muted-foreground">{plate.name || `Plate ${plate.index}`}</h4>
          {plate.filamentColors?.map((color, slotIndex) => {
            const current = assignments.data?.items.find(row => row.plateIndex === plate.index && row.slotIndex === slotIndex);
            const spool = spools.data?.items.find(row => row.id === current?.filamentId);
            return (
              <div key={slotIndex} className="flex items-center gap-2 text-xs">
                <span className="size-3 shrink-0 rounded-full border border-border" style={{ backgroundColor: color }} />
                <span className="w-10 shrink-0">Slot {slotIndex + 1}</span>
                {canWrite ? <PrintSelect label={`Plate ${plate.index} slot ${slotIndex + 1} filament`}
                  value={current?.filamentId ?? "none"} disabled={assign.isPending || assignments.isPending || spools.isPending}
                  options={[{ value: "none", label: "Unassigned" }, ...options]}
                  onChange={filamentId => assign.mutate({ plateIndex: plate.index, slotIndex, filamentId })} />
                  : <span className="text-muted-foreground">{spool?.colorName ?? "Unassigned"}</span>}
              </div>
            );
          })}
        </div>
      ))}
      {(assign.error || assignments.isError || spools.isError) && <p role="alert" className="text-xs text-destructive">
        {assign.error?.message ?? "Could not load filament assignments."}
      </p>}
    </section>
  );
}
