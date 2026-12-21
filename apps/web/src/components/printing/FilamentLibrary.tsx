import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import type { FilamentInput, MoveSpool, PlateMetadata, UpdateFilament } from "@enmesh/shared";
import { Plus, Search, ShoppingCart } from "lucide-react";
import { api, type FilamentDto } from "../../lib/api.js";
import { PrinterFleet } from "./PrinterFleet.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";
import { SpoolScanner, SpoolLabel } from "./SpoolLabels.js";
import { balance, place, StockStation } from "./StockStation.js";

function FilamentEditor({ spool, pending, error, onSave, onClose, onRemove }: {
  spool?: FilamentDto; pending: boolean; error?: Error | null;
  onSave: (input: UpdateFilament) => void; onClose: () => void; onRemove: () => void;
}) {
  const imported = spool?.spoolmanId != null;
  const [kind, setKind] = useState(spool?.kind ?? "spool");
  const [color, setColor] = useState(spool?.colorHex ?? "#0f766e");
  const [weight, setWeight] = useState(String(spool?.remainingGrams ?? ""));
  const [dates, setDates] = useState(spool?.dried ?? []);
  const [date, setDate] = useState("");
  const [price, setPrice] = useState(String(spool?.pricePerKg ?? ""));
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] space-y-4 overflow-y-auto p-5">
      <DialogTitle className="pr-10">{spool ? "Edit filament" : "Add filament"}</DialogTitle>
      <DialogDescription>{imported ? "The inventory source controls the material and weight. Hub keeps your local details." :
        "Leave weight blank if you have not measured it yet."}</DialogDescription>
      <form className="space-y-4 text-xs" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const field = (key: string) => String(data.get(key) ?? "").trim();
        const amount = (key: string) => field(key) ? Number(field(key)) : null;
        const grams = weight ? Number(weight) : null;
        onSave({
          ...(!imported ? { kind, brand: field("brand"), material: field("material"),
            colorName: field("colorName"), colorHex: color,
            ...(!spool || grams !== spool.remainingGrams ? { remainingGrams: grams } : {}) } : {}),
          ...(!spool?.location ? { storage: field("storage") || null } : {}),
          preset: field("preset") || null, lowStockGrams: amount("low"), tareGrams: amount("tare"),
          pricePerKg: price ? Number(price) : null, currency: price ? field("currency") : null,
          dried: date ? [...new Set([...dates, date])].sort() : dates, shopping: data.has("shopping"),
        });
      }}>
        {!imported && <div className="space-y-1">Track as
          <PrintSelect label="Track as" disabled={!!spool?.location} value={kind}
            options={[{ value: "spool", label: "Individual spool" }, { value: "bulk", label: "Total by weight" }]}
            onChange={v => setKind(v === "bulk" ? "bulk" : "spool")} />
        </div>}
        <div className="grid grid-cols-2 gap-3">
          <label>Material<Input name="material" required disabled={imported} maxLength={50} defaultValue={spool?.material} placeholder="PLA" /></label>
          <label>Brand<Input name="brand" required disabled={imported} maxLength={100} defaultValue={spool?.brand} /></label>
          <label>Color name<Input name="colorName" required disabled={imported} maxLength={100} defaultValue={spool?.colorName} /></label>
          <label>Color hex<span className="flex gap-1">
            <input type="color" aria-label="Pick a color" disabled={imported} className="size-9 shrink-0 bg-transparent"
              value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#000000"} onChange={e => setColor(e.target.value)} />
            <Input aria-label="Color hex" required disabled={imported} pattern="#[0-9a-fA-F]{6}" maxLength={7}
              value={color} onChange={e => setColor(e.target.value)} /></span></label>
          <label>Remaining weight (g)<Input type="number" disabled={imported} min="0" max="100000" step="any"
            value={weight} onChange={e => setWeight(e.target.value)} /></label>
          <label>Empty weight (g)<Input name="tare" type="number" min="0" max="100000" step="any" defaultValue={spool?.tareGrams ?? ""} /></label>
          {!spool?.location && <label>Storage location<Input name="storage" maxLength={100} defaultValue={spool?.storage ?? ""} placeholder="Shelf B" /></label>}
          <label>Filament preset<Input name="preset" maxLength={100} defaultValue={spool?.preset ?? ""} /></label>
          <label>Price per kg<Input type="number" step="0.001" min="0" max="1000000" value={price} onChange={e => setPrice(e.target.value)} /></label>
          <label>Currency<Input name="currency" placeholder="USD" maxLength={3} pattern="[a-zA-Z]{3}" required={!!price} defaultValue={spool?.currency ?? ""} /></label>
          <label>Low stock at (g)<Input name="low" type="number" min="0" max="100000" step="any" defaultValue={spool?.lowStockGrams ?? ""} /></label>
          <label className="flex items-center gap-2"><input type="checkbox" name="shopping" defaultChecked={spool?.shopping} />On shopping list</label>
        </div>
        <div className="space-y-2">
          <label className="block">Add drying date<Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <div className="flex flex-wrap gap-1">{dates.map(day => <button key={day} type="button"
            className="rounded border border-border px-2 py-1" aria-label={"Remove " + day}
            onClick={() => setDates(dates.filter(d => d !== day))}>{day} ×</button>)}</div>
        </div>
        {error && <p role="alert" className="text-destructive">{error.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {spool && <Button type="button" className="mr-auto" variant="ghost" disabled={pending} onClick={onRemove}>Remove</Button>}
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{spool ? "Save changes" : "Add filament"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

type Change = { spool: FilamentDto; move: MoveSpool } | { spool?: FilamentDto; patch: UpdateFilament };
const grams = (n: number) => Number(n.toFixed(3)) + " g";
function source(s: FilamentDto) {
  if (s.spoolmanId == null) return s.kind === "bulk" ? "Bulk · Hub" : "Hub";
  return (s.inventoryProvider === "filaman" ? "FilaMan" : "Spoolman") + " #" + s.spoolmanId;
}

export function FilamentLibrary({ orgId, canWrite, onShowQueue }: {
  orgId: string; canWrite: boolean; onShowQueue: () => void;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments });
  const printers = useQuery({ queryKey: ["printers", orgId], queryFn: api.listPrinters });
  const [editor, setEditor] = useState<FilamentDto | "new" | null>(null);
  const [station, setStation] = useState<FilamentDto | null>(null);
  const [remove, setRemove] = useState<FilamentDto | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const refresh = () => Promise.all(["filaments", "plate-filaments", "plate-plans", "print-queue", "print-runs"]
    .map(k => client.invalidateQueries({ queryKey: [k, orgId] })));
  const save = useMutation({
    mutationFn: (input: Change) => "move" in input ? api.moveSpool(input.spool.id, input.move)
      : input.spool ? api.updateFilament(input.spool.id, { ...input.patch, expectedVersion: input.spool.stockVersion })
      : api.createFilament(input.patch as FilamentInput),
    onSuccess: async () => { await refresh(); setEditor(null); setStation(null); },
    onError: refresh,
  });
  const deletion = useMutation({
    mutationFn: (id: string) => api.deleteFilament(id),
    onSuccess: async () => { await refresh(); setRemove(null); },
  });
  const stock = query.data?.items ?? [];
  const filters = {
    All: stock, Loaded: stock.filter(s => s.location && !s.stale),
    "Low stock": stock.filter(s => balance(s).low), Shopping: stock.filter(s => s.shopping),
    "Check location": stock.filter(s => s.stale || s.spoolmanMissing),
  };
  const shown = filters[filter as keyof typeof filters].filter(s =>
    [s.colorName, s.material, s.brand, s.preset, s.id, place(s), source(s)].join(" ").toLowerCase().includes(search.toLowerCase().trim()));
  return <main className="min-w-0 flex-1 overflow-y-auto px-4 py-5 lg:px-7">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold tracking-tight">Filament Library</h1>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onShowQueue}>Print Queue</Button>
        <SpoolScanner spools={stock} onMatch={id => { setFilter("All"); setSearch(id); }} />
        {canWrite && <Button size="sm" onClick={() => { save.reset(); setEditor("new"); }}><Plus className="size-4" /> Add filament</Button>}
      </div>
    </header>
    <div className="my-4 flex flex-wrap items-center gap-3">
      <label className="relative min-w-48 flex-1">
        <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <Input aria-label="Search filament" className="pl-9" placeholder="Search material, printer, feeder or shelf"
          value={search} onChange={e => setSearch(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-1">{Object.entries(filters).map(([label, rows]) =>
        (label !== "Check location" || rows.length > 0 || filter === label) &&
        <Button size="sm" variant={filter === label ? "outline" : "ghost"} aria-pressed={filter === label}
          key={label} onClick={() => { setFilter(label); setSearch(""); }}>
          {label} <span className="font-mono text-xs text-muted-foreground">{rows.length}</span></Button>)}</div>
    </div>
    {query.isPending && <p role="status">Loading filaments…</p>}
    {query.isError && <p role="alert">Could not load the library. Refresh to try again.</p>}
    {query.isSuccess && !shown.length && <p className="py-6 text-sm text-muted-foreground">
      {stock.length ? filter === "Shopping" ? "Use the cart next to a material to add it to your list." : "No matches. Try All or clear your search." : "Add a spool or connect an inventory source below."}</p>}
    {save.error && !editor && !station && <p role="alert">{save.error.message}</p>}
    <ul className="divide-y divide-border border-y border-border">{shown.map(s => {
      const { low, free, reserved } = balance(s);
      return <li key={s.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 py-4">
        <div className="flex min-w-0 flex-[1_1_190px] items-center gap-3">
          <span className="size-11 shrink-0 rounded-full border border-white/15 shadow-inner"
            style={{ background: `radial-gradient(circle, var(--background) 16%, transparent 18%), repeating-radial-gradient(transparent 0 2px, #0002 2px 3px), ${s.colorHex}` }} />
          <div className="min-w-0 break-words">
            <h2 className="text-sm font-semibold">{s.colorName} · {s.material}</h2>
            <p className="text-xs text-muted-foreground">{s.brand} · {source(s)} · {s.id.slice(0, 6)}</p>
          </div>
        </div>
        <div className="min-w-0 flex-[1_1_160px] break-words text-sm">
          <p>{place(s)}</p>
          {s.stale && <p className="text-xs text-amber-400">Last known location · check before use</p>}
          {s.spoolmanMissing && <p className="text-xs text-amber-400">Missing from latest sync</p>}
          <p className="text-xs text-muted-foreground">{[s.preset, s.dried?.length && "Dried " + s.dried.at(-1),
            s.pricePerKg != null && s.pricePerKg + " " + s.currency + "/kg"].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="min-w-0 flex-[1_1_140px] text-sm tabular-nums">
          <p>{s.remainingGrams === null ? "Weight unknown" : grams(s.remainingGrams) + " left"}
            {low && <span className="ml-2 text-xs font-medium text-amber-400">Low stock</span>}</p>
          {!!s.reservations?.length && <p className="text-xs text-muted-foreground">
            {reserved === null ? "Reservation unknown" : grams(reserved) + " reserved"}
            {free !== null && (free < 0 ? " · short " + grams(-free) : " · " + grams(free) + " free")}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {canWrite && <Button size="sm" variant="ghost" disabled={save.isPending} aria-pressed={!!s.shopping}
            aria-label={s.shopping ? "Remove from shopping list" : "Add to shopping list"}
            onClick={() => save.mutate({ spool: s, patch: { shopping: !s.shopping } })}>
            <ShoppingCart className={s.shopping ? "size-4 text-primary" : "size-4"} /></Button>}
          <SpoolLabel spool={s} canWrite={canWrite} />
          {canWrite && <>
            <Button size="sm" variant="outline" onClick={() => { save.reset(); setStation(s); }}>{s.spoolmanId == null ? "Weigh or move" : "Move"}</Button>
            <Button size="sm" variant="ghost" onClick={() => { save.reset(); setEditor(s); }}>Edit</Button>
          </>}
        </div>
      </li>;
    })}</ul>
    <PrinterFleet orgId={orgId} inventory />
    {station && <StockStation spool={station} spools={stock} printers={printers.data?.items ?? []}
      pending={save.isPending} error={save.error?.message} close={() => setStation(null)}
      move={move => save.mutate({ spool: station, move })} weigh={patch => save.mutate({ spool: station, patch })} />}
    {editor && <FilamentEditor spool={editor === "new" ? undefined : editor} pending={save.isPending} error={save.error}
      onSave={patch => save.mutate({ spool: editor === "new" ? undefined : editor, patch })} onClose={() => setEditor(null)}
      onRemove={() => { deletion.reset(); if (editor !== "new") setRemove(editor); setEditor(null); }} />}
    {remove && <RemovePrintRecord title={`Remove ${remove.colorName}?`}
      description="This removes the local record and clears its plate and queue assignments."
      pending={deletion.isPending} error={deletion.error?.message} onClose={() => setRemove(null)}
      onRemove={() => deletion.mutate(remove.id)} />}
  </main>;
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
