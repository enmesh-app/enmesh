import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { filterRuns, journalCsv, lastGood, JournalNoteSchema, plateSetup, type Journal, type JournalNote, type JournalRun } from "@enmesh/shared";
import { api, apiFetch } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { RunTotals } from "./RunTotals.js";

const base = "/api/v1/run-journal";
const fmt = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
const weight = (value: number | null) => value === null ? "Unknown" : value.toLocaleString() + " g";
const textField = "min-w-0 w-full rounded-md border border-border bg-background px-3 py-2";
function readings(row: JournalRun) {
  const { setup, plan } = row;
  return {
    Printer: row.printerName, Outcome: row.outcome, Firmware: setup?.firmware, Mode: setup?.mode,
    Nozzle: setup?.nozzle, "Hot end": setup?.hotend, Enclosure: setup?.enclosure,
    Bed: setup?.bed && [setup.bed.x, setup.bed.y, setup.bed.z].join(" × ") + " mm",
    "Printer profile": setup?.printerProfile, "Machine material": setup?.material,
    "Slice profile": plan?.printerProfile, "Slice nozzle": plan?.nozzle, "Slice material": plan?.material,
    Slicer: plan?.slicer, Process: plan?.process, Plate: plan?.plateIndex,
    "Feeder slots": plan?.slots.map(s => (s.slot + 1) + " · " + s.filamentId.slice(0, 8)).join(", "),
    Material: row.material, Used: weight(row.grams), Waste: weight(row.wasteGrams),
    Time: row.seconds == null ? "Unknown" : Math.round(row.seconds / 60) + " min",
    "Planned time": row.estimatedSeconds != null ? Math.round(row.estimatedSeconds / 60) + " min" : null,
    "Planned weight": row.estimatedGrams != null ? weight(row.estimatedGrams) : null,
    "Material cost": row.cost == null ? null : +row.cost.toFixed(4) + " " + row.currency,
    Energy: row.note.energyKwh != null ? row.note.energyKwh + " kWh · " + row.note.energySource : null,
    "Machine notes": setup?.notes,
  };
}

function Comparison({ row, other, auto }: { row: JournalRun; other?: JournalRun; auto: boolean }) {
  const first = readings(row), second = other && readings(other);
  const keys = Object.keys(first) as (keyof typeof first)[];
  return <div className="grid gap-2">
    <h3 className="font-semibold">Setup at print time</h3>
    {other && <p className="text-xs text-muted-foreground">{auto ? "Last good setup" : "Comparing with"} · {other.filename || "Print"} · {fmt(other.date)}</p>}
    <table className="w-full table-fixed text-left text-sm">
      <thead><tr className="text-xs text-muted-foreground"><th className="py-1">Setting</th><th>This print</th>
        {other && <th>{auto ? "Last good" : "Comparison"}</th>}</tr></thead>
      <tbody>{keys.map(key => {
        const a = first[key] ?? "", b = second?.[key] ?? "";
        if (a === "" && b === "") return null;
        return <tr key={key} className="border-t border-border">
          <th scope="row" className="py-1.5 pr-1 font-normal text-muted-foreground">{key}</th>
          <td className={other && a !== b ? "font-semibold text-teal-700 dark:text-teal-300" : ""}>{a === "" ? "—" : a}</td>
          {other && <td>{b === "" ? "—" : b}</td>}
        </tr>;
      })}</tbody>
    </table>
    {row.originalNotes && <p className="text-sm">{row.originalNotes}</p>}
    {row.revision && <details><summary className="cursor-pointer text-xs text-muted-foreground">File revision · {row.revision.slice(0, 10)}</summary>
      <code className="text-xs">{row.revision}</code></details>}
  </div>;
}

function RunDetails({ row, items, orgId, canWrite, close }: {
  row: JournalRun; items: JournalRun[]; orgId: string; canWrite: boolean; close: () => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<JournalNote>(row.note);
  const [tags, setTags] = useState(row.note.tags.join(", "));
  const [draftVersion, setDraftVersion] = useState(row.version);
  const [compare, setCompare] = useState("");
  const [preset, setPreset] = useState("");
  const [error, setError] = useState("");
  const other = items.find(item => item.key === compare);
  const previous = lastGood(items, row);
  const save = useMutation({
    mutationFn: () => apiFetch<{ saved: boolean }>(base + "/" + encodeURIComponent(row.key), {
      method: "PUT", body: JSON.stringify({ version: draftVersion, note: draft }),
    }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["run-journal", orgId] }); close(); },
  });
  const reload = useMutation({
    mutationFn: async () => {
      const latest = await client.fetchQuery({ queryKey: ["run-journal", orgId], staleTime: 0,
        queryFn: () => apiFetch<Journal>(base) });
      const match = latest.items.find(r => r.key === row.key);
      if (!match) throw new Error("This print is no longer available.");
      return match;
    },
    onSuccess: latest => {
      setDraft(latest.note); setTags(latest.note.tags.join(", ")); setDraftVersion(latest.version); save.reset();
    },
  });
  const photo = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData(); body.set("photo", file);
      return apiFetch<{ saved: boolean }>(base + "/" + encodeURIComponent(row.key) + "/photos", { method: "POST", body });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["run-journal", orgId] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch<{ saved: boolean }>(base + "/" + encodeURIComponent(row.key) +
      "/photos/" + encodeURIComponent(id), { method: "DELETE", body: "{}" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["run-journal", orgId] }),
  });
  async function reuse() {
    if (!reusable || row.outcome !== "done" || !preset.trim()) return;
    try { await api.platePreset(preset.trim(), reusable); await client.invalidateQueries({ queryKey: ["plate-plans", orgId] }); setPreset(""); setError("Setup saved. Check plate details before use."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save setup."); }
  }
  const change = (field: keyof JournalNote, value: string | number | string[] | null) => setDraft({ ...draft, [field]: value });
  const reusable = row.plan ? plateSetup(row.plan) : row.printerId && row.setup?.nozzle &&
    row.setup.material && row.setup.printerProfile ? {
      printerId: row.printerId, nozzle: row.setup.nozzle, material: row.setup.material,
      process: "", printerProfile: row.setup.printerProfile, slicer: null,
      costPerKg: null, slots: [],
    } : null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="grid max-h-[90dvh] min-w-0 max-w-3xl grid-cols-1 gap-4 overflow-y-auto p-5 [overflow-wrap:anywhere]">
      <DialogTitle className="break-words pr-8">{row.filename || "Print record"}</DialogTitle>
      <DialogDescription>{row.printerName || "Printer unknown"} · {fmt(row.date)} · {row.outcome}</DialogDescription>
      <div className="grid min-w-0 grid-cols-1 [&_button]:min-w-0 [&_button>span]:truncate">
        <PrintSelect label="Compare with another print" value={compare || "none"} onChange={v => setCompare(v === "none" ? "" : v)}
          options={[{ value: "none", label: previous ? "Compare with last good setup" : "Compare with another print" },
            ...items.filter(item => item.key !== row.key).map(item => ({ value: item.key,
              label: (item.filename || "Print") + " · " + item.outcome + " · " + fmt(item.date) }))]} />
      </div>
      <Comparison row={row} other={other ?? previous} auto={!other} />
      {!canWrite && (row.note.notes || row.note.failure || row.note.fix || row.note.energyKwh != null) &&
        <div className="grid gap-1 border-t pt-3 text-sm">
          {row.note.notes && <p>Notes · {row.note.notes}</p>}
          {row.note.failure && <p>Failure · {row.note.failure}</p>}
          {row.note.fix && <p>What fixed it · {row.note.fix}</p>}
          {row.note.energyKwh != null && <p>Energy · {row.note.energyKwh} kWh ({row.note.energySource})</p>}
        </div>}
      {canWrite && reusable && row.outcome === "done" && <div className="flex flex-wrap gap-2">
        <Input aria-label="Saved setup name" value={preset} maxLength={80} onChange={event => setPreset(event.target.value)}
          placeholder="Name this working setup" className="min-w-44 flex-1" />
        <Button type="button" variant="outline" onClick={reuse} disabled={!preset.trim()}>Save as plate setup</Button>
      </div>}
      {canWrite && <div className="grid gap-3 border-t border-border pt-3">
        <h3 className="font-semibold">Print notes</h3>
        <label className="text-sm">Tags, separated by commas<Input value={tags}
          onChange={event => {
            setTags(event.target.value);
            change("tags", event.target.value.split(",").map(tag => tag.trim()).filter(Boolean));
          }} /></label>
        {(["notes", "failure", "fix"] as const).map(field => <label key={field} className="grid gap-1 text-sm capitalize">
          {field === "fix" ? "What fixed it" : field === "failure" ? "Failure reason" : "Notes"}
          <textarea className={textField} rows={2} maxLength={field === "notes" ? 2000 : field === "fix" ? 1000 : 500}
            value={draft[field]} onChange={event => change(field, event.target.value)} />
        </label>)}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-sm">Energy (kWh)<Input type="number" min="0" step="0.001"
            value={draft.energyKwh ?? ""} onChange={event => change("energyKwh", event.target.value ? Number(event.target.value) : null)} /></label>
          <PrintSelect label="Energy source" value={draft.energySource} onChange={v => change("energySource", v)}
            options={[{ value: "measured", label: "Measured energy" }, { value: "estimated", label: "Estimated energy" }]} />
        </div>
        <Button type="button" disabled={save.isPending || !JournalNoteSchema.safeParse(draft).success}
          onClick={() => save.mutate()}>Save print notes</Button>
      </div>}
      <div className="grid gap-2 border-t border-border pt-3"><h3 className="font-semibold">Photos</h3>
        <div className="flex flex-wrap gap-2">{row.photos.map(id => <div key={id} className="space-y-1">
          <img className="h-24 w-24 rounded-md object-cover" alt={"Print photo " + id.slice(0, 8)}
            src={base + "/" + encodeURIComponent(row.key) + "/photos/" + encodeURIComponent(id) + "?org_id=" + encodeURIComponent(orgId)} />
          {canWrite && <Button type="button" size="sm" variant="ghost" disabled={remove.isPending}
            onClick={() => remove.mutate(id)}>Remove photo</Button>}
        </div>)}</div>
        {canWrite && row.photos.length < 4 && <label className="text-sm">Add photo
          <Input type="file" accept="image/jpeg,image/png,image/webp" disabled={photo.isPending} onChange={event => {
            const file = event.target.files?.[0];
            if (!file) return;
            if (file.size > 5_000_000) { setError("Choose a photo under 5 MB."); return; }
            photo.mutate(file);
          }} /></label>}
      </div>
      {save.error && <Button type="button" size="sm" variant="outline" disabled={reload.isPending}
        onClick={() => reload.mutate()}>Reload current notes</Button>}
      {reload.error && <p role="alert">{reload.error.message}</p>}
      {(error || save.error || photo.error || remove.error) && <p role="status" className="text-sm">
        {error || save.error?.message || photo.error?.message || remove.error?.message}</p>}
    </DialogContent>
  </Dialog>;
}

export function RunJournal({ orgId, canWrite }: { orgId: string; canWrite: boolean }) {
  const query = useQuery({ queryKey: ["run-journal", orgId], queryFn: () => apiFetch<Journal>(base), refetchOnMount: "always" });
  const [search, setSearch] = useState("");
  const [printerId, setPrinterId] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [outcome, setOutcome] = useState("all");
  const [selected, setSelected] = useState("");
  const items = filterRuns(query.data?.items ?? [], { search, printerId, from, to, outcome });
  function download() {
    const url = URL.createObjectURL(new Blob([journalCsv(items)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "enmesh-print-history.csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return <section className="grid min-w-0 gap-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="text-lg font-semibold">Print history</h2>
        <p className="text-sm text-muted-foreground">Find what worked, what failed and the setup you used.</p></div>
      <Button type="button" variant="outline" onClick={download} disabled={!items.length}>Export visible history</Button>
    </div>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
      <Input aria-label="Search print history" placeholder="Search file, revision, material, tags or notes"
        value={search} onChange={event => setSearch(event.target.value)} className="lg:col-span-2" />
      <PrintSelect label="Filter printer" value={printerId} onChange={setPrinterId}
        options={[{ value: "all", label: "All printers" }, ...(query.data?.printers ?? [])
          .map(printer => ({ value: printer.id, label: printer.name + (printer.disconnected ? " · Disconnected" : "") }))]} />
      <PrintSelect label="Filter outcome" value={outcome} onChange={setOutcome}
        options={["all", "done", "partial", "failed", "cancelled", "unknown"].map(value =>
          ({ value, label: value === "all" ? "All outcomes" : value }))} />
      <div className="grid min-w-0 grid-cols-2 gap-2 xl:col-span-2"><Input className="min-w-0" aria-label="From date" type="date" value={from}
        onChange={event => setFrom(event.target.value)} /><Input className="min-w-0" aria-label="To date" type="date" value={to}
        onChange={event => setTo(event.target.value)} /></div>
    </div>
    <RunTotals items={items} />
    {query.isLoading && <p>Loading print history…</p>}
    {query.error && <p role="alert">{query.error.message}</p>}
    {!query.isLoading && !query.error && !items.length && <p className="rounded-lg border p-4 text-sm">No prints match these filters.</p>}
    <ul className="grid min-w-0 grid-cols-1 gap-2">{items.map(row => <li key={row.key}>
      <Button variant="outline" className="h-auto w-full min-w-0 justify-start p-3 text-left [overflow-wrap:anywhere]" onClick={() => setSelected(row.key)}>
        <span className="grid min-w-0 flex-1 grid-cols-1 gap-1">
          <strong className="truncate">{row.filename || "Print record"}</strong>
          <span className="whitespace-normal text-xs text-muted-foreground">{row.printerName || "Printer unknown"} · {fmt(row.date)}
            {row.revision && <span title={row.revision}> · {row.revision.slice(0, 10)}</span>}{row.material && " · " + row.material}</span>
          {row.note.tags.length > 0 && <span className="whitespace-normal text-xs">{row.note.tags.join(" · ")}</span>}
        </span>
        <span className={"rounded px-2 py-1 text-xs font-medium capitalize " + (row.outcome === "done" ?
          "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : row.outcome === "failed" ?
            "bg-red-500/10 text-red-700 dark:text-red-300" : "bg-muted")}>{row.outcome}</span>
      </Button>
    </li>)}</ul>
    {selected && query.data?.items.find(item => item.key === selected) && <RunDetails key={selected}
      row={query.data.items.find(item => item.key === selected)!} items={query.data.items} orgId={orgId}
      canWrite={canWrite} close={() => setSelected("")} />}
  </section>;
}
