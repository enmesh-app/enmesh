import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "@enmesh/ui";
import type { MaintenanceBoard, ServiceLogInput, ServiceScheduleInput } from "@enmesh/shared";
import { apiFetch } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

const base = "/api/v1/workshop/maintenance";
export function useMaintenance(orgId: string, enabled = true) {
  return useQuery({ queryKey: ["workshop-maintenance", orgId],
    queryFn: () => apiFetch<MaintenanceBoard>(base), enabled, refetchInterval: 30_000 });
}
const date = (value: string) => new Date(value).toLocaleString();
const fields = (s: string) => s.split("\n").map(v => v.trim()).filter(Boolean);

export function Maintenance({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const query = useMaintenance(orgId);
  const client = useQueryClient();
  const [printerId, setPrinterId] = useState(() => query.data?.schedules.find(s => s.due)?.printerId ?? query.data?.printers[0]?.id ?? "");
  const [name, setName] = useState("");
  const [days, setDays] = useState("");
  const [hours, setHours] = useState("");
  const [grams, setGrams] = useState("");
  const [warning, setWarning] = useState("none");
  const [checklist, setChecklist] = useState("");
  const [parts, setParts] = useState("");
  const [consumables, setConsumables] = useState("");
  const [kind, setKind] = useState<ServiceLogInput["kind"]>("note");
  const [scheduleId, setScheduleId] = useState("");
  const [notes, setNotes] = useState("");
  const [logAt, setLogAt] = useState("");
  const [completed, setCompleted] = useState<string[]>([]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["workshop-maintenance", orgId] }),
      client.invalidateQueries({ queryKey: ["workshop", orgId] }),
      client.invalidateQueries({ queryKey: ["plate-plans", orgId] }),
    ]);
  };
  const addSchedule = useMutation({
    mutationFn: (value: ServiceScheduleInput) => apiFetch(base + "/schedules", { method: "POST", body: JSON.stringify(value) }),
    onSuccess: async () => { setName(""); setDays(""); setHours(""); setGrams(""); setWarning("none");
      setChecklist(""); setParts(""); setConsumables(""); await refresh(); },
  });
  const addLog = useMutation({
    mutationFn: (value: ServiceLogInput) => apiFetch(base + "/logs", { method: "POST", body: JSON.stringify(value) }),
    onSuccess: async () => { setNotes(""); setCompleted([]); setLogAt(""); setKind("note"); setScheduleId(""); await refresh(); },
  });
  const pause = useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) =>
      apiFetch(base + "/printers/" + id + "/pause", { method: "PUT", body: JSON.stringify({ paused }) }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(base + "/schedules/" + id, { method: "DELETE", body: "{}" }),
    onSuccess: async () => { setScheduleId(""); setCompleted([]); setKind("note"); await refresh(); },
  });
  const data = query.data;
  const chosen = printerId || data?.printers[0]?.id || "";
  const selectedSchedule = data?.schedules.find(s => s.id === scheduleId && s.printerId === chosen);
  if (query.isPending) return <p>Loading maintenance history…</p>;
  if (query.error) return <p role="alert">Hub could not load maintenance history. Try again.</p>;
  return <section className="grid min-w-0 grid-cols-1 gap-5 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="text-lg font-semibold">Machine service</h2>
        <p className="text-sm text-muted-foreground">Keep changes and service beside each printer’s print history.</p></div>
      <span className="rounded-full bg-muted px-3 py-1 text-sm">{data?.dueCount ?? 0} due</span>
    </header>
    {!data?.printers.length && <p>Add a printer to keep its service log here.</p>}
    {!!data?.printers.length && <>
      <PrintSelect label="Printer" value={chosen} options={data.printers.map(p => ({ value: p.id, label: p.name + (p.disconnected ? " · Disconnected" : "") + (data.schedules.some(s => s.printerId === p.id && s.due) ? " · Service due" : "") }))}
        onChange={id => {
          setPrinterId(id); setScheduleId(""); setCompleted([]); setNotes(""); setLogAt(""); setKind("note");
        }} />
      {(pause.error || remove.error) && <p role="alert">{pause.error?.message ?? remove.error?.message}</p>}
      {data.printers.filter(p => p.id === chosen).map(p => <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
        <span>{p.disconnected ? "Disconnected · History retained" : p.paused ? "New assignments paused for service" : "New assignments allowed"}</span>
        {canManage && !p.disconnected && <Button size="sm" variant="outline" disabled={pause.isPending}
          onClick={() => pause.mutate({ id: p.id, paused: !p.paused })}>{p.paused ? "Resume assignments" : "Pause new assignments"}</Button>}
      </div>)}
      <div className="grid gap-2">
        <h3 className="font-semibold">Service reminders</h3>
        {!data.schedules.some(s => s.printerId === chosen) && <p className="text-sm text-muted-foreground">No reminders for this printer.</p>}
        {data.schedules.filter(s => s.printerId === chosen).map(s => <article key={s.id} className="rounded-xl border border-border p-3">
          <p className="font-medium">{s.name} · {s.due ? "Due" : "On schedule"}</p>
          <p className="text-sm text-muted-foreground">{[s.intervalDays && s.intervalDays + " days",
            s.printHours && s.printHours + " print hours", s.materialGrams && s.materialGrams + " g",
            s.warningKind && "Warning · " + s.warningKind].filter(Boolean).join(" or ")}</p>
          <p className="text-sm">{s.reasons.join(", ") || "No threshold reached"} · {s.hoursSinceService.toFixed(1)} print hours · {s.gramsSinceService.toFixed(1)} g since service</p>
          <p className="text-xs text-muted-foreground">Last service {s.lastServiceAt ? date(s.lastServiceAt) : "not recorded"}</p>
          {!!s.checklist.length && <p className="text-sm">Checklist {s.checklist.join(", ")}</p>}
          {!!s.parts.length && <p className="text-sm">Parts {s.parts.join(", ")}</p>}
          {!!s.consumables.length && <p className="text-sm">Consumables {s.consumables.join(", ")}</p>}
          {canManage && <Button size="sm" variant="ghost" onClick={() => { setScheduleId(s.id); setKind("service"); setCompleted([]); document.getElementById("machine-notes")?.focus(); }}>Log service</Button>}
          {canManage && <Button size="sm" variant="ghost" disabled={remove.isPending}
            onClick={() => { if (window.confirm("Remove this reminder? Dated service entries stay in the machine log.")) remove.mutate(s.id); }}>Remove reminder</Button>}
        </article>)}
      </div>
      {canManage && <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <form className="grid min-w-0 grid-cols-1 content-start gap-2 rounded-xl border border-border p-4" onSubmit={e => {
          e.preventDefault();
          addSchedule.mutate({ printerId: chosen, name, intervalDays: days ? Number(days) : null,
            printHours: hours ? Number(hours) : null, materialGrams: grams ? Number(grams) : null,
            warningKind: warning === "none" ? null : warning as ServiceScheduleInput["warningKind"],
            checklist: fields(checklist), parts: fields(parts), consumables: fields(consumables) });
        }}>
          <h3 className="font-semibold">Schedule service</h3>
          <label>Name<Input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
          <label>Interval (days)<Input type="number" min={1} value={days} onChange={e => setDays(e.target.value)} /></label>
          <label>Print hours<Input type="number" min={0.1} step="any" value={hours} onChange={e => setHours(e.target.value)} /></label>
          <label>Material used (g)<Input type="number" min={0.1} step="any" value={grams} onChange={e => setGrams(e.target.value)} /></label>
          <PrintSelect label="Device warning" value={warning} options={[
            { value: "none", label: "None" }, { value: "paused", label: "Paused" },
            { value: "runout", label: "Runout" }, { value: "error", label: "Error" }, { value: "offline", label: "Offline" },
          ]} onChange={setWarning} />
          <label>Checklist, one per line<textarea className="min-h-20 w-full rounded-md border border-border bg-background p-2" value={checklist} onChange={e => setChecklist(e.target.value)} /></label>
          <label>Parts, one per line<textarea className="min-h-16 w-full rounded-md border border-border bg-background p-2" value={parts} onChange={e => setParts(e.target.value)} /></label>
          <label>Consumables, one per line<textarea className="min-h-16 w-full rounded-md border border-border bg-background p-2" value={consumables} onChange={e => setConsumables(e.target.value)} /></label>
          {addSchedule.error && <p role="alert">{addSchedule.error.message}</p>}
          <Button type="submit" disabled={addSchedule.isPending || !name.trim() || !(days || hours || grams || warning !== "none")}>Add reminder</Button>
        </form>
        <form className="grid min-w-0 grid-cols-1 content-start gap-2 rounded-xl border border-border p-4" onSubmit={e => {
          e.preventDefault();
          addLog.mutate({ printerId: chosen, kind, scheduleId: kind === "service" ? scheduleId || null : null, at: logAt ? new Date(logAt).toISOString() : new Date().toISOString(),
            notes, details: {}, completed: kind === "service" ? completed : [] });
        }}>
          <h3 className="font-semibold">Record a machine change</h3>
          <p className="text-sm text-muted-foreground">Choose the type of work and enter the time. Leave the date blank for now.</p>
          <PrintSelect label="Change" value={kind} options={["service","modification","firmware","nozzle","tuning","calibration","note"].map(v => ({ value:v, label:v }))} onChange={v => setKind(v as ServiceLogInput["kind"])} />
          {kind === "service" && <PrintSelect label="Schedule" value={scheduleId || "none"} options={[{value:"none",label:"No schedule"},...data.schedules.filter(s => s.printerId === chosen).map(s=>({value:s.id,label:s.name}))]} onChange={v => { setScheduleId(v === "none" ? "" : v); setCompleted([]); }} />}
          {kind === "service" && selectedSchedule?.checklist.map(item => <label key={item} className="flex gap-2"><input type="checkbox" checked={completed.includes(item)}
            onChange={e => setCompleted(e.target.checked ? [...completed,item] : completed.filter(v=>v!==item))} />{item}</label>)}
          <label>Date and time<Input type="datetime-local" value={logAt}
            onChange={e=>setLogAt(e.target.value)} /></label>
          <label>Notes<textarea id="machine-notes" required maxLength={2000} className="min-h-24 w-full rounded-md border border-border bg-background p-2" value={notes} onChange={e=>setNotes(e.target.value)} /></label>
          {addLog.error && <p role="alert">{addLog.error.message}</p>}
          <Button type="submit" disabled={addLog.isPending || !notes.trim() || (kind==="service" && (!scheduleId || selectedSchedule?.checklist.some(v=>!completed.includes(v))))}>Save entry</Button>
        </form>
      </div>}
      <div className="grid gap-2"><h3 className="font-semibold">Machine log</h3>
        {data.logs.filter(l => l.printerId === chosen).map(l => <article key={l.id} className="rounded-xl border border-border p-3">
          <p className="font-medium">{l.kind} · {date(l.at)}</p><p className="whitespace-pre-wrap text-sm">{l.notes}</p>
          {l.completed.length > 0 && <p className="text-xs text-muted-foreground">Completed · {l.completed.join(", ")}</p>}
        </article>)}
      </div>
    </>}
  </section>;
}
