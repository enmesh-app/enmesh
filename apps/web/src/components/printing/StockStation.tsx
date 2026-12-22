import { useState } from "react";
import { isInventoryKind, type MoveSpool, type PrinterSummary, type UpdateFilament } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import type { FilamentDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

export function place(s: FilamentDto) {
  const l = s.location;
  if (!l) return s.storage || "No location";
  return [s.printerName || "Unknown printer", l.feeder, "Slot " + (l.slot + 1), "Tool " + (l.tool + 1),
    l.backupFor != null && "Backup for " + (l.backupFor + 1)].filter(Boolean).join(" · ");
}

export function balance(s: FilamentDto) {
  const holds = s.reservations ?? [];
  const reserved = holds.some(r => r.grams === null) ? null : holds.reduce((n, r) => n + r.grams!, 0);
  const free = reserved === null || s.remainingGrams === null ? null : s.remainingGrams - reserved;
  const low = s.remainingGrams !== null && (free ?? s.remainingGrams) <= (s.lowStockGrams ?? 0);
  return { reserved, free, low };
}

type Props = {
  spool: FilamentDto; spools: FilamentDto[]; printers: PrinterSummary[];
  weigh: (patch: UpdateFilament) => void; move: (input: MoveSpool) => void;
  close: () => void; pending: boolean; error?: string;
};

export function StockStation({ spool, spools, printers, weigh, move, close, pending, error }: Props) {
  const current = spool.location;
  const machines = printers.filter(p => !isInventoryKind(p.kind) && !p.control?.disconnected);
  const [printerId, setPrinter] = useState(current && machines.some(p => p.id === current.printerId) ? current.printerId : "shelf");
  const [storage, setStorage] = useState(spool.storage ?? "");
  const [feeder, setFeeder] = useState(current?.feeder ?? "Direct");
  const [slot, setSlot] = useState(String((current?.slot ?? 0) + 1));
  const [tool, setTool] = useState(String((current?.tool ?? 0) + 1));
  const [backup, setBackup] = useState(current?.backupFor == null ? "" : String(current.backupFor + 1));
  const [tare, setTare] = useState(String(spool.tareGrams ?? ""));
  const [gross, setGross] = useState("");
  const net = gross && tare ? Math.round((Number(gross) - Number(tare)) * 1000) / 1000 : null;
  const shelf = printerId === "shelf";
  const other = spools.find(s => s.id !== spool.id && s.location?.printerId === printerId &&
    s.location.feeder.toLowerCase() === feeder.trim().toLowerCase() && s.location.slot === Number(slot) - 1);
  const expectedVersion = spool.stockVersion!;
  return <Dialog open onOpenChange={open => { if (!open && !pending) close(); }}>
    <DialogContent className="max-h-[90dvh] space-y-4 overflow-y-auto p-5">
      <DialogTitle className="break-words pr-8">{spool.colorName} · {spool.material}</DialogTitle>
      <DialogDescription className="break-words">{place(spool)} · {spool.remainingGrams ?? "?"} g</DialogDescription>
      {spool.spoolmanId == null ? <form className="space-y-3 border-b border-border pb-4 text-xs" onSubmit={e => {
        e.preventDefault();
        if (net !== null && net >= 0) weigh({ expectedVersion, grossGrams: Number(gross), tareGrams: Number(tare) });
      }}>
        <div className="grid grid-cols-2 gap-3">
          <label>Total on scale (g)<Input type="number" min="0" max="200000" step="any" required
            value={gross} onChange={e => setGross(e.target.value)} /></label>
          <label>Empty weight (g)<Input type="number" min="0" max="100000" step="any" required
            value={tare} onChange={e => setTare(e.target.value)} /></label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <output>{net === null ? "Enter both weights." : net < 0 ? "Check the empty weight." : net + " g of material"}</output>
          <Button type="submit" size="sm" disabled={pending || net == null || net < 0 || net > 100000}>Save weight</Button>
        </div>
      </form> : <p className="text-xs">Sync the inventory source to update the weight.</p>}
      <form className="space-y-3 text-xs" onSubmit={e => {
        e.preventDefault();
        if (spool.kind === "bulk") return weigh({ expectedVersion, storage: storage.trim() || null });
        move({ expectedVersion, storage: shelf ? storage.trim() || null : null,
          location: shelf ? null : { printerId, feeder, slot: Number(slot) - 1, tool: Number(tool) - 1,
            backupFor: backup ? Number(backup) - 1 : null },
          swap: other ? { id: other.id, expectedVersion: other.stockVersion! } : undefined });
      }}>
        {spool.kind !== "bulk" && <div className="space-y-1">Move to
          <PrintSelect label="Destination" value={printerId} onChange={setPrinter}
            options={[{ label: "Storage", value: "shelf" }, ...machines.map(p => ({ value: p.id, label: p.name }))]} />
        </div>}
        {shelf ? <label className="block">Storage location<Input placeholder="Shelf B, bin 4" value={storage}
          maxLength={100} onChange={e => setStorage(e.target.value)} /></label> : <>
          <label className="block">Feeder<Input required maxLength={50} value={feeder} onChange={e => setFeeder(e.target.value)} /></label>
          <div className="grid grid-cols-3 gap-2">
            <label>Slot<Input type="number" required min="1" max="1000" value={slot} onChange={e => setSlot(e.target.value)} /></label>
            <label>Tool<Input type="number" required min="1" max="1000" value={tool} onChange={e => setTool(e.target.value)} /></label>
            <label>Backup for slot<Input type="number" placeholder="None" min="1" max="1000" value={backup} onChange={e => setBackup(e.target.value)} /></label>
          </div>
          {backup && Number(backup) === Number(slot) && <p role="alert">Choose a different slot to back up.</p>}
          {other && <p className="break-words">Swap with {other.brand} {other.colorName} {other.material}. Its new location will be {place(spool)}.</p>}
        </>}
        <p className="text-muted-foreground">Record the physical move here. Hub sends no commands to the printer.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>Cancel</Button>
          <Button type="submit" disabled={pending || (!shelf && !!backup && Number(backup) === Number(slot))}>{other ? "Swap spools" : "Save location"}</Button>
        </div>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
}
