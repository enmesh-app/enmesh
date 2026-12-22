import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "@enmesh/ui";
import { ArrowLeft, Monitor, Printer, Search, X } from "lucide-react";
import type { PrinterEvent, WorkshopFilter, WorkshopPreferences, WorkshopPrinter } from "@enmesh/shared";
import { api } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { PrinterJobReview } from "./PrinterJobReview.js";
import { WorkshopAlerts } from "./WorkshopAlerts.js";
import { WorkshopEditor } from "./WorkshopEditor.js";
import { Maintenance, useMaintenance } from "./Maintenance.js";
import { RunJournal } from "./RunJournal.js";
import { WorkshopTransfer } from "./WorkshopTransfer.js";
import { WorkshopRules } from "./WorkshopRules.js";
import { WorkshopConnections } from "./WorkshopConnections.js";
import { MachineRow } from "./WorkshopRow.js";
import { matchesView, modes, workshopRows } from "./workshop-status.js";
import { queueItemName } from "./checklist.js";

const empty: WorkshopFilter = { mode: "all", search: "" };
const options = [
  { value: "all", label: "All printers" }, { value: "attention", label: "Needs attention" },
  { value: "active", label: "Active" }, { value: "pinned", label: "Pinned" },
  ...Object.entries(modes).filter(([key]) => key !== "normal").map(([value, label]) => ({ value, label })),
];

export function Workshop({ orgId, canWrite, onQueue, onBack, onBuild, wall, setWall }: {
  orgId: string; canWrite: boolean; onQueue: () => void; onBack: () => void;
  onBuild: (id: string, buildId: string, name: string) => void;
  wall: boolean; setWall: (wall: boolean) => void;
}) {
  const client = useQueryClient();
  const workshop = useQuery({ queryKey: ["workshop", orgId], queryFn: api.workshop, refetchInterval: 15_000, refetchOnMount: "always" });
  const queue = useQuery({ queryKey: ["print-queue", orgId], queryFn: api.listPrintQueue, refetchInterval: 15_000, refetchOnMount: "always" });
  const [filter, setFilter] = useState(empty);
  const [section, setSection] = useState("Printers");
  const maintenance = useMaintenance(orgId, !wall);
  const due = maintenance.data?.dueCount ?? 0;
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, edit] = useState<WorkshopPrinter[]>([]);
  const [reviewId, review] = useState<string>();
  const [focusJobId, setFocusJobId] = useState<string>();
  // An offline wall display still needs to age its readings without a successful refetch.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const preferences = useMutation({
    mutationFn: api.saveWorkshopViews,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workshop", orgId] });
      setSaving(false);
      setViewName("");
    },
  });

  const data = workshop.data;
  const items = queue.data?.items ?? [];
  const prefs: WorkshopPreferences = data?.preferences ?? { views: [], pins: [] };
  const save = (values: Partial<WorkshopPreferences>) => preferences.mutate({ ...prefs, ...values });
  const rows = workshopRows(data?.printers ?? [], items, prefs.pins, now);
  const matches = rows.filter(row => matchesView(row, filter, prefs.pins));
  const visible = new Set(matches.map(row => row.printer.id));
  const hiddenAlerts = rows.filter(row => row.attention && !visible.has(row.printer.id));
  const selectedRows = matches.filter(r => selected.includes(r.printer.id)).map(r => r.printer);
  const canEdit = !wall && data?.canManage && canWrite;
  const canSave = !wall && canWrite && !preferences.isPending;
  const current = rows.find(row => row.printer.id === reviewId)?.printer;
  const known = new Set(rows.map(row => row.printer.id));
  const unresolved = new Set(data?.unresolved.map(build => build.queueId));
  const unassigned = items.filter(item => item.status === "printing" && !unresolved.has(item.id) &&
    (!item.dispatchPrinterId || !known.has(item.dispatchPrinterId)));
  const attention = rows.filter(row => row.attention).length;
  const active = rows.filter(row => row.active).length;
  const changeView = (next: WorkshopFilter) => { setFilter(next); setSelected([]); setSaving(false); };
  const openBuild = (model: string, build: string, name: string) => { review(undefined); onBuild(model, build, name); };
  const openEvent = useCallback((event: PrinterEvent) => {
    review(event.printerId);
    setFocusJobId(event.jobId ?? undefined);
  }, []);
  const link = new URLSearchParams(window.location.search);
  const initialIncidentId = link.get("tab") === "workshop" && link.get("org_id") === orgId ? link.get("incident") : null;

  return <main className="min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:p-6 lg:p-8">
    <div className="mx-auto grid max-w-[1500px] min-w-0 grid-cols-1 gap-5 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {!wall && <Button className="mb-1 -ml-2 md:hidden" size="sm" variant="ghost" onClick={onBack}>
            <ArrowLeft className="size-3" aria-hidden /> Back to catalog</Button>}
          <h1 className="text-2xl font-semibold tracking-tight">Workshop</h1>
          {data && <p className="mt-1 text-muted-foreground">{attention} {attention === 1 ? "needs" : "need"} attention · {active} active · {rows.length} {rows.length === 1 ? "printer" : "printers"}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => { setWall(!wall); setSection("Printers"); setSelected([]); setSaving(false); }}>
            <Monitor className="size-4" aria-hidden />{wall ? "Exit wall display" : "Wall display"}
          </Button>
          {!wall && <Button size="sm" onClick={onQueue}><Printer className="size-4" aria-hidden />Print Queue</Button>}
        </div>
      </header>
      {(workshop.isError || queue.isError) && <p role="alert" className="text-destructive">Workshop updates stopped. Check your connection. Earlier readings can be stale.</p>}
      {workshop.isPending && <p role="status">Loading workshop…</p>}
      {!wall && <nav aria-label="Workshop views" className="flex flex-wrap gap-1 border-b border-border">
        {["Printers", "Print history", "Service", "Rules", "Move records", "Connections"].map(name => <button key={name} type="button"
          className="flex items-center gap-1.5 border-b-2 border-transparent px-2 py-2 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-foreground sm:px-4"
          aria-pressed={section === name} onClick={() => setSection(name)}>
          {name}{name === "Service" && due > 0 && <span className="rounded bg-amber-500/15 px-1 text-xs text-amber-800 dark:text-amber-300">{due} due</span>}
        </button>)}
      </nav>}
      {data && !wall && section === "Print history" && <RunJournal orgId={orgId} canWrite={canWrite} />}
      {data && !wall && section === "Service" && <Maintenance orgId={orgId} canManage={Boolean(canEdit)} />}
      {data && !wall && section === "Rules" && <WorkshopRules key={orgId} orgId={orgId} canManage={Boolean(canEdit)}
        groups={[...new Set(data.printers.map(p => p.profile.group).filter((g): g is string => Boolean(g)))].sort()} />}
      {data && !wall && section === "Move records" && <WorkshopTransfer key={orgId} orgId={orgId} canManage={Boolean(canEdit)} />}
      {data && !wall && section === "Connections" && (data.canManage
        ? <WorkshopConnections key={orgId} orgId={orgId} />
        : <p className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">Ask a workspace administrator to manage connections.</p>)}
      {data && (wall || section === "Printers") && <>
        <WorkshopAlerts orgId={orgId} printers={data.printers} canAct={canWrite && !wall} canManage={Boolean(canEdit)} wall={wall}
          initialIncidentId={initialIncidentId} onOpenEvent={openEvent} />
        {!!(unassigned.length || data.unresolved.length) && <section aria-label="Unconfirmed plates" className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
          <h2 className="font-semibold">Check the outcome</h2>
          {[...data.unresolved, ...unassigned.map(item => item.build ?? { name: queueItemName(item),
            plate: item.notes ?? "", queueId: item.id, modelSetId: "", buildId: "" })].map((b,i) =>
            <div key={b.queueId + i} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">{[b.name, b.plate].filter(Boolean).join(" · ")}</span>
              {!wall && (b.buildId ? <Button size="sm" variant="outline" onClick={() => openBuild(b.modelSetId, b.buildId, b.name)}>Open build</Button>
                : <Button size="sm" variant="outline" onClick={onQueue}>Review in queue</Button>)}
            </div>)}
        </section>}
        {!rows.length ? <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <h2 className="font-semibold">No printers connected</h2>
          <p className="mt-1 text-muted-foreground">Connect a printer in Print Queue to see readings here. You can still track builds manually.</p>
        </div> : <>
          {!wall && <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 basis-full sm:flex-1">
                <Search aria-hidden className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
                <Input className="pl-9" aria-label="Find printers" maxLength={150} placeholder="Find a printer, setup or project"
                  value={filter.search} onChange={e => changeView({ ...filter, search: e.target.value })} />
              </div>
              <div className="min-w-0 flex-1 sm:max-w-48">
                <PrintSelect label="Printer filter" value={filter.mode} options={options}
                  onChange={v => changeView({ ...filter, mode: v as WorkshopFilter["mode"] })} />
              </div>
              {canWrite && <Button size="sm" variant="outline" onClick={() => setSaving(!saving)}>Save view</Button>}
              {canEdit && selectedRows.length > 0 && <Button size="sm" onClick={() => edit(selectedRows)}>Organize ({selectedRows.length})</Button>}
            </div>
            {saving && <form className="flex min-w-0 gap-2" onSubmit={e => {
              e.preventDefault();
              save({ views: [...prefs.views, { ...filter, name: viewName.trim() }] });
            }}>
              <Input aria-label="View name" placeholder="Name this view" maxLength={80} value={viewName} onChange={e => setViewName(e.target.value)} />
              <Button type="submit" disabled={!canSave || !viewName.trim() || prefs.views.some(v => v.name === viewName.trim())}>Save</Button>
              <Button variant="ghost" onClick={() => setSaving(false)}>Cancel</Button>
            </form>}
            {preferences.isError && <p role="alert" className="text-destructive">{preferences.error.message}</p>}
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{matches.length} of {rows.length} shown</span>
              {(filter.search || filter.mode !== "all") && <Button size="sm" variant="ghost" onClick={() => changeView(empty)}>Clear filters</Button>}
              {prefs.views.map(({ name, search, mode }) => <div key={name} className="inline-flex max-w-full items-center rounded-md border border-border">
                <Button variant="ghost" size="sm" className="min-w-0" onClick={() => changeView({ search, mode })}><span className="truncate">{name}</span></Button>
                {canWrite && <Button variant="ghost" size="icon" disabled={!canSave} aria-label={"Delete view " + name}
                  onClick={() => save({ views: prefs.views.filter(v => v.name !== name) })}><X className="size-3" aria-hidden /></Button>}
              </div>)}
            </div>
          </div>}
          {!!hiddenAlerts.length && <p role="status" className="text-amber-800 dark:text-amber-300">
            Outside this view · <span className="[overflow-wrap:anywhere]">{hiddenAlerts.slice(0, 3).map(r => r.name).join(", ")}</span>
            {hiddenAlerts.length > 3 && ` and ${hiddenAlerts.length - 3} more`} {hiddenAlerts.length === 1 ? "needs" : "need"} attention.{" "}
            <button type="button" className="underline" onClick={() => changeView(empty)}>Show all</button>
          </p>}
          {!matches.length && <p>No printers match this view.</p>}
          {!!matches.length && <ul aria-label="Workshop printers" className="min-w-0 divide-border rounded-xl border border-border bg-card">
            {matches.map(row => {
              const { printer } = row;
              const pinned = prefs.pins.includes(printer.id);
              return <MachineRow key={printer.id} row={row} wall={wall} selected={selected.includes(printer.id)}
                pinned={pinned} pin={canSave ? () => save({ pins: pinned ? prefs.pins.filter(id => id !== printer.id) : [...prefs.pins, printer.id] }) : undefined}
                edit={canEdit ? () => edit([printer]) : undefined}
                select={() => setSelected(ids => ids.includes(printer.id) ? ids.filter(id => id !== printer.id) : [...ids, printer.id])}
                build={openBuild} showQueue={onQueue} history={() => { setFocusJobId(undefined); review(printer.id); }} />;
            })}
          </ul>}
        </>}
      </>}
      {current && !wall && <PrinterJobReview key={current.id + ":" + (focusJobId ?? "")} orgId={orgId} printer={current} queue={items} canWrite={canWrite}
        canManage={Boolean(canEdit)} focusJobId={focusJobId} onBuild={openBuild} onClose={() => { review(undefined); setFocusJobId(undefined); }} />}
      {!!editing.length && canEdit && <WorkshopEditor orgId={orgId} selected={editing} close={() => { edit([]); setSelected([]); }} />}
    </div>
  </main>;
}
