import { useMemo, useState } from "react";
import { Button, Input } from "@enmesh/ui";
import { layoutSize, materialReadiness, printerFit, type PlatePlan, type PlateSuccess, type WorkshopPrinter } from "@enmesh/shared";
import type { FileEntryDto, FilamentDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

const printerName = (printer: WorkshopPrinter) => printer.profile.nickname
  ? `${printer.profile.nickname} (${printer.name})` : printer.name;
const verdictOrder = { fits: 0, unknown: 1, change: 2, excluded: 3 };
export function PlateMatch({ file, slice, plan, printers, filaments, last, queueId, copies = 1, onChange }: {
  file: FileEntryDto; slice: FileEntryDto | null; plan: PlatePlan; printers: WorkshopPrinter[];
  filaments: FilamentDto[]; last: PlateSuccess | null; queueId?: string; copies?: number; onChange: (patch: Partial<PlatePlan>) => void;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const source = slice ?? file;
  const printable = source.category === "gcode" || Boolean(slice);
  const plates = source.extractedMetaJson.gcode?.plates;
  const metadata = plan.slicePlate !== null && plan.slicePlate !== undefined ? plates?.[plan.slicePlate] : plates?.length === 1 ? plates[0] : undefined;
  const size = plan.layout ? layoutSize(plan.layout) : file.dimensionsMm;
  const request = useMemo(() => ({
    size, format: printable ? source.format : "", nozzle: plan.nozzle || undefined,
    printerProfile: plan.printerProfile || metadata?.profile,
    material: plan.material || metadata?.material, grams: plan.grams ?? metadata?.filamentGrams,
    slots: plan.slots.map(slot => {
      const spool = filaments.find(row => row.id === slot.filamentId);
      return { slot: slot.slot, material: spool?.material ?? null, remainingGrams: spool?.remainingGrams };
    }),
    reservedPrinterId: plan.printerId, last: last && { printerId: last.printerId, setup: last.setup },
  }), [size, source.format, printable, metadata, plan, filaments, last]);
  const readiness = (printerId: string | null) => materialReadiness({ ...plan, printerId, grams: request.grams ?? null },
    filaments, queueId, copies);
  const matches = printers.map(printer => ({ printer, fit: printerFit(printer, { ...request, readiness: readiness(printer.id) }) }))
    .sort((a, b) => verdictOrder[a.fit.verdict] - verdictOrder[b.fit.verdict] || printerName(a.printer).localeCompare(printerName(b.printer)));
  const selected = matches.find(row => row.printer.id === plan.printerId);
  const preview = matches.find(row => row.printer.id === previewId) ?? selected ?? matches[0];
  const availableSpools = filaments.filter(spool => !spool.spoolmanMissing);
  const stockCheck = readiness(plan.printerId);
  const hints = file.extractedMetaJson.filaments ?? [];
  const plateHint = file.extractedMetaJson.plates?.find(plate => plate.index === plan.plateIndex);
  const addSlot = (slot: number) => {
    if (plan.slots.length >= 64 || plan.slots.some(row => row.slot === slot)) return;
    const first = availableSpools[0];
    if (first) onChange({ slots: [...plan.slots, { slot, filamentId: first.id }] });
  };
  const nextSlot = Array.from({ length: 64 }, (_, slot) => slot).find(slot => !plan.slots.some(row => row.slot === slot));
  return <section aria-label="Printer fit" className="space-y-4 rounded-xl border border-border p-4">
    <div><h3 className="font-semibold">Choose a printer</h3>
      <p className="text-sm text-muted-foreground">Compare recorded facts, then confirm the machine at your workbench. This choice does not start a print.</p></div>
    <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-2" aria-label="Printer suggestions">
      {matches.map(({ printer, fit }) => <button key={printer.id} type="button" aria-pressed={preview?.printer.id === printer.id}
        className="flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
        onClick={() => setPreviewId(printer.id)}><span className="min-w-0 truncate">{printerName(printer)}</span><span className="shrink-0 text-xs">{fit.verdict === "change" ? "Needs a change" : fit.verdict === "unknown" ? "Check details" : fit.verdict === "excluded" ? "Unavailable" : "Fits"}</span></button>)}
      {!matches.length && <p className="text-sm text-muted-foreground">No printer profiles are available.</p>}
    </div>
    {preview && <div role="status" className="space-y-2 text-sm">
      <p className="font-medium">{printerName(preview.printer)} · {preview.fit.verdict}{selected?.printer.id === preview.printer.id ? " · selected" : ""}</p>
      {!printable && <p>Choose a slicer and review the returned print file before checking file support.</p>}
      <ul className="max-h-48 divide-y divide-border overflow-y-auto text-xs">{preview.fit.reasons.map((reason, index) =>
        <li key={reason.field + index} className="grid gap-1 py-1.5 sm:grid-cols-[9rem_1fr]">
          <span className={reason.verdict === "fits" ? "text-primary" : "text-amber-700 dark:text-amber-300"}>
            {reason.verdict === "fits" ? "✓" : "·"} <span className="capitalize">{reason.field}</span>
          </span>
          <span>{reason.detail}</span>
        </li>)}</ul>
      {selected?.printer.id !== preview.printer.id && <Button size="sm" variant="outline" disabled={preview.fit.verdict === "excluded"}
        onClick={() => onChange({ printerId: preview.printer.id })}>Use this printer</Button>}
    </div>}
    {selected && <Button size="sm" variant="ghost" onClick={() => onChange({ printerId: null })}>Clear printer choice</Button>}
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="text-sm">Required nozzle<Input value={plan.nozzle} maxLength={80}
        onChange={event => onChange({ nozzle: event.target.value })} placeholder="Example 0.4 mm" /></label>
      <label className="text-sm">Slicer printer profile<Input value={plan.printerProfile} maxLength={120}
        onChange={event => onChange({ printerProfile: event.target.value })} placeholder="Name in slicer" /></label>
      <label className="text-sm">Material<Input value={plan.material} maxLength={120}
        onChange={event => onChange({ material: event.target.value })} placeholder="Example PETG" /></label>
    </div>
    <div className="space-y-2"><h4 className="font-medium">Plate slots</h4>
      {plateHint && <p className="text-xs text-muted-foreground">{plateHint.name || `Plate ${plan.plateIndex + 1}`} · {plateHint.filamentColors?.join(", ") || "colors unknown"} · {plateHint.filamentGrams ?? "unknown"} g estimated.</p>}
      {hints.length > 0 && <p className="text-xs text-muted-foreground">File hints · {hints.map(hint => `slot ${(hint.slot ?? 0) + 1}: ${hint.type ?? "material unknown"}${hint.color ? ` ${hint.color}` : ""}`).join(" · ")}. Confirm each assignment.</p>}
      {hints.filter(hint => hint.slot !== undefined && hint.slot >= 0 && hint.slot < 64 && !plan.slots.some(row => row.slot === hint.slot)).map(hint =>
        <Button key={hint.slot} size="sm" variant="outline" disabled={!availableSpools.length} onClick={() => addSlot(hint.slot!)}>Map hinted slot {hint.slot! + 1}</Button>)}
      {plan.slots.map(({ slot, filamentId }) => <div key={slot} className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1"><PrintSelect label={`Spool for slot ${slot + 1}`} value={availableSpools.some(spool => spool.id === filamentId) ? filamentId : ""}
          options={availableSpools.map(spool => ({ value: spool.id,
            label: `${spool.brand} ${spool.material} ${spool.colorName} · ${spool.remainingGrams ?? "unknown"} g recorded` }))}
          onChange={id => onChange({ slots: plan.slots.map(row => row.slot === slot ? { ...row, filamentId: id } : row) })} /></div>
        <label className="w-28 text-xs">Slot estimate (g)<Input type="number" min="0" step="any"
          value={plan.slots.find(row => row.slot === slot)?.grams ?? ""} placeholder="Unknown"
          onChange={event => onChange({ slots: plan.slots.map(row => row.slot === slot ?
            { ...row, grams: event.target.value === "" ? null : Number(event.target.value) } : row) })} /></label>
        <span className="basis-full text-xs text-muted-foreground">
          {(() => { const spool = filaments.find(row => row.id === filamentId);
            const check = stockCheck.find(row => row.slot === slot)!;
            const color = plateHint?.filamentColors?.[slot];
            const amount = (g: number | null) => g === null ? "Unknown" : Number(g.toFixed(3)) + " g";
            return <>{check.detail} {amount(check.grams)} needed · {amount(check.available)} after other reservations.
              {spool && plan.material && spool.material.toLowerCase() !== plan.material.toLowerCase() &&
              " Material differs from the plate."}{spool && color && /^#[0-9a-f]{6}$/i.test(color) &&
              color.toLowerCase() !== spool.colorHex.toLowerCase() && " Color differs from the file."}</>; })()}
        </span>
        {!availableSpools.some(spool => spool.id === filamentId) && <span className="text-xs text-destructive">Selected spool unavailable. Choose another or remove this mapping.</span>}
        <Button size="sm" variant="ghost" onClick={() => onChange({ slots: plan.slots.filter(row => row.slot !== slot) })}>Remove slot {slot + 1}</Button>
      </div>)}
      {nextSlot !== undefined && <Button size="sm" variant="outline" disabled={!availableSpools.length} onClick={() => addSlot(nextSlot)}>Add slot {nextSlot + 1}</Button>}
      <p className="text-xs text-muted-foreground">Stock is a record. Check what is loaded on each printer before printing.</p>
    </div>
    {last && <p className="text-xs text-muted-foreground">Last confirmed success · {printers.find(p => p.id === last.printerId)?.profile.nickname || last.printerId} · {new Date(last.endedAt).toLocaleString()}</p>}
  </section>;
}
