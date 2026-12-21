import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { Bell, BellOff, Settings2 } from "lucide-react";
import {
  alertChannels, alertKinds, defaultAlertSettings,
  type AlertChannel, type AlertKind, type AlertRule, type AlertSettings,
  type PrinterEvent, type PrinterIncident, type WorkshopAlerts as WorkshopAlertsData,
  type WorkshopPrinter,
} from "@enmesh/shared";
import { apiFetch } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { AlertDelivery } from "./AlertDelivery.js";

const base = "/api/v1/workshop/alerts";
const label: Record<AlertKind, string> = {
  paused: "Paused", runout: "Filament runout", error: "Printer error", offline: "Connection lost", complete: "Print completed",
};
const channelLabel: Record<AlertChannel, string> = {
  push: "Browser", email: "Email", message: "Message", webhook: "Webhook",
};
const date = (value: string) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function useWorkshopAlerts(orgId: string) {
  return useQuery({ queryKey: ["workshop-alerts", orgId], queryFn: () => apiFetch<WorkshopAlertsData>(base),
    refetchInterval: 15_000, refetchOnMount: "always", retry: false });
}

export function WorkshopAlerts({ orgId, printers, canAct, canManage, wall, initialIncidentId, onOpenEvent }: {
  orgId: string; printers: WorkshopPrinter[]; canAct: boolean; canManage: boolean; wall: boolean;
  initialIncidentId?: string | null; onOpenEvent: (event: PrinterEvent) => void;
}) {
  const client = useQueryClient();
  const alerts = useWorkshopAlerts(orgId);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const openedLink = useRef<string | null>(null);
  const incident = useQuery({ queryKey: ["workshop-incident", orgId, initialIncidentId],
    queryFn: () => apiFetch<PrinterIncident>(`${base}/${encodeURIComponent(initialIncidentId!)}`),
    enabled: Boolean(initialIncidentId), retry: false });
  useEffect(() => {
    if (!incident.data || incident.data.events.length !== 1) return;
    const key = orgId + ":" + incident.data.id;
    if (openedLink.current === key) return;
    openedLink.current = key;
    onOpenEvent(incident.data.events[0]!);
  }, [incident.data, onOpenEvent, orgId]);
  const action = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "acknowledge" | "mute" | "unmute" }) =>
      apiFetch(`${base}/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ action }) }),
    onSuccess: async () => { await Promise.all([
      client.invalidateQueries({ queryKey: ["workshop-alerts", orgId] }),
      client.invalidateQueries({ queryKey: ["workshop-incident", orgId] }),
    ]); },
  });
  const incidents = alerts.data?.incidents ?? [];
  const shown = incident.data ? [incident.data, ...incidents.filter(value => value.id !== incident.data!.id)] : incidents;
  return <>
    {(shown.length > 0 || !wall) && <section aria-label="Workshop alerts" className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Bell className="size-4 shrink-0 text-amber-600" aria-hidden />
          <h2 className="font-semibold">Alerts</h2>
          <span className="text-xs text-muted-foreground">{shown.length} {shown.length === 1 ? "incident" : "incidents"}</span>
        </div>
        {!wall && <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={() => setDeliveryOpen(true)}>My delivery</Button>
          {canManage && <Button variant="outline" size="sm" disabled={!alerts.data} onClick={() => setSettingsOpen(true)}>
            <Settings2 className="size-3.5" aria-hidden /> Alert rules
          </Button>}
        </div>}
      </div>
      {alerts.isError && <p role="alert" className="text-sm text-destructive">Alerts could not be refreshed. Check your connection.</p>}
      {incident.isError && <p role="alert" className="text-sm text-destructive">The linked incident is unavailable or you do not have access.</p>}
      {action.isError && <p role="alert" className="text-sm text-destructive">The incident could not be updated. Try again.</p>}
      {!alerts.isPending && shown.length === 0 && <p className="text-xs text-muted-foreground">No active incidents. Printer readings and job history remain available below.</p>}
      {shown.length > 0 && <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {(expanded ? shown : shown.slice(0, 3)).map(item => {
          const names = [...new Set(item.events.map(event => printers.find(printer => printer.id === event.printerId)?.profile.nickname ||
            printers.find(printer => printer.id === event.printerId)?.name || event.name))];
          const single = item.events.length === 1 ? item.events[0] : undefined;
          const muted = item.mutedUntil && Date.parse(item.mutedUntil) > Date.now();
          const tone = item.kind === "complete" ? "border-teal-500/30 bg-teal-500/5" : "border-amber-500/30 bg-amber-500/5";
          return <li key={item.id} className={"min-w-0 rounded-lg border p-3 [overflow-wrap:anywhere] " + tone}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>{label[item.kind]}</strong>
              <time className="text-xs text-muted-foreground" dateTime={item.openedAt}>{date(item.openedAt)}</time>
            </div>
            <p className="mt-1 text-xs">{names.join(", ")}{single?.filename && " · " + single.filename}</p>
            {muted && item.mutedUntil && <p className="mt-1 text-xs text-muted-foreground"><BellOff className="mr-1 inline size-3" aria-hidden />Muted until {date(item.mutedUntil)}</p>}
            {item.acknowledgedAt && <p className="mt-1 text-xs text-muted-foreground">Acknowledged {date(item.acknowledgedAt)}</p>}
            {!wall && <div className="mt-2 flex flex-wrap gap-1.5">
              {single && <Button size="sm" onClick={() => onOpenEvent(single)}>{single.jobId ? "Open print" : "Open printer"}</Button>}
              {item.events.length > 1 && item.events.map(event => <Button key={event.id} size="sm" variant="outline" className="max-w-full"
                title={event.filename ?? undefined} onClick={() => onOpenEvent(event)}>
                <span className="truncate">{printers.find(printer => printer.id === event.printerId)?.profile.nickname || event.name}
                  {event.filename && " · " + event.filename}</span>
              </Button>)}
              {canAct && !item.acknowledgedAt && <Button size="sm" variant="outline" disabled={action.isPending}
                onClick={() => action.mutate({ id: item.id, action: "acknowledge" })}>Acknowledge</Button>}
              {canAct && !item.acknowledgedAt && <Button size="sm" variant="ghost" disabled={action.isPending}
                onClick={() => action.mutate({ id: item.id, action: muted ? "unmute" : "mute" })}>
                {muted ? "Unmute" : "Mute 1h"}</Button>}
            </div>}
          </li>;
        })}
      </ul>}
      {shown.length > 3 && (wall ? <p className="text-xs text-muted-foreground">{shown.length - 3} more incidents</p>
        : <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? "Show fewer incidents" : `Show ${shown.length - 3} more incidents`}
        </Button>)}
    </section>}
    {deliveryOpen && !wall && <Dialog open onOpenChange={setDeliveryOpen}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto p-5">
        <DialogTitle>My delivery</DialogTitle>
        <DialogDescription>Choose where you receive the alerts your workspace allows. Changes save as you go.</DialogDescription>
        <AlertDelivery orgId={orgId} canManage={canManage} />
      </DialogContent>
    </Dialog>}
    {settingsOpen && !wall && canManage && <AlertSettingsDialog orgId={orgId} printers={printers}
      initial={alerts.data?.settings ?? defaultAlertSettings} close={() => setSettingsOpen(false)} />}
  </>;
}

function AlertSettingsDialog({ orgId, printers, initial, close }: {
  orgId: string; printers: WorkshopPrinter[]; initial: AlertSettings; close: () => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<AlertSettings>(() => structuredClone(initial));
  const [scope, setScope] = useState<"group" | "printer">("group");
  const [target, setTarget] = useState("");
  const save = useMutation({
    mutationFn: () => apiFetch<AlertSettings>(`${base}/settings`, { method: "PUT", body: JSON.stringify(draft) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["workshop-alerts", orgId] }); close(); },
  });
  const groups = [...new Set(printers.map(printer => printer.profile.group).filter((value): value is string => Boolean(value)))].sort();
  const choices = scope === "group" ? groups.map(value => ({ value, label: value })) :
    printers.map(printer => ({ value: printer.id, label: printer.profile.nickname || printer.name }));
  const addRule = () => {
    if (!target || draft.rules.some(rule => rule.scope === scope && rule.target === target)) return;
    const group = scope === "printer" ? printers.find(p => p.id === target)?.profile.group : undefined;
    const inherit = draft.rules.find(rule => rule.scope === "group" && rule.target === group) ?? draft.defaults;
    setDraft(current => ({ ...current, rules: [...current.rules, { scope, target,
      events: [...inherit.events], channels: [...inherit.channels] }] }));
    setTarget("");
  };
  const updateRule = (index: number, rule: AlertRule) => setDraft(current => ({ ...current,
    rules: current.rules.map((value, i) => i === index ? rule : value) }));
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) close(); }}>
    <DialogContent className="max-h-[90dvh] max-w-2xl space-y-4 overflow-y-auto p-5 text-sm">
      <DialogTitle>Workshop alert rules</DialogTitle>
      <DialogDescription>Printer rules take priority over group rules. Group rules take priority over defaults. Each member opts in under My delivery.</DialogDescription>
      <RuleChoices heading="Default events" events={draft.defaults.events} channels={draft.defaults.channels}
        change={value => setDraft(current => ({ ...current, defaults: value }))} />
      <div className="space-y-2 rounded-lg border border-border p-3">
        <h3 className="font-semibold">Quiet hours</h3>
        <label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(draft.quiet)}
          onChange={event => setDraft(current => ({ ...current, quiet: event.target.checked
            ? { start: "22:00", end: "07:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null }))} /> Pause delivery during quiet hours</label>
        {draft.quiet && <div className="grid gap-2 sm:grid-cols-3">
          <label>From<Input type="time" value={draft.quiet.start} onChange={event => setDraft(current => ({ ...current,
            quiet: current.quiet && { ...current.quiet, start: event.target.value } }))} /></label>
          <label>Until<Input type="time" value={draft.quiet.end} onChange={event => setDraft(current => ({ ...current,
            quiet: current.quiet && { ...current.quiet, end: event.target.value } }))} /></label>
          <label>Time zone<Input value={draft.quiet.timeZone} onChange={event => setDraft(current => ({ ...current,
            quiet: current.quiet && { ...current.quiet, timeZone: event.target.value } }))} /></label>
        </div>}
        <p className="text-xs text-muted-foreground">During quiet hours, new alerts appear only in Workshop.</p>
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">Group and printer overrides</h3>
        {draft.rules.map((rule, index) => <div key={rule.scope + rule.target} className="rounded-lg border border-border p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <strong>{rule.scope === "group" ? "Group" : "Printer"} · {rule.scope === "printer"
              ? printers.find(printer => printer.id === rule.target)?.profile.nickname || printers.find(printer => printer.id === rule.target)?.name || rule.target : rule.target}</strong>
            <Button size="sm" variant="ghost" onClick={() => setDraft(current => ({ ...current,
              rules: current.rules.filter((_, i) => i !== index) }))}>Remove rule</Button>
          </div>
          <RuleChoices heading="Events and delivery" events={rule.events} channels={rule.channels}
            change={value => updateRule(index, { ...rule, ...value })} />
        </div>)}
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-32"><PrintSelect label="Rule scope" value={scope} options={[{ value: "group", label: "Group" }, { value: "printer", label: "Printer" }]}
            onChange={value => { setScope(value as "group" | "printer"); setTarget(""); }} /></div>
          <div className="min-w-40 flex-1"><PrintSelect label="Rule target" value={target} options={choices}
            onChange={setTarget} /></div>
          <Button size="sm" variant="outline" disabled={!target || draft.rules.some(rule => rule.scope === scope && rule.target === target)} onClick={addRule}>Add rule</Button>
        </div>
      </div>
      {save.isError && <p role="alert" className="text-destructive">Rules could not be saved. Check each field and try again.</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={save.isPending} onClick={close}>Cancel</Button>
        <Button disabled={save.isPending || (draft.quiet != null && (draft.quiet.start === draft.quiet.end || !draft.quiet.timeZone))}
          onClick={() => save.mutate()}>Save rules</Button></div>
    </DialogContent>
  </Dialog>;
}

function RuleChoices({ heading, events, channels, change }: {
  heading: string; events: AlertKind[]; channels: AlertChannel[];
  change: (next: { events: AlertKind[]; channels: AlertChannel[] }) => void;
}) {
  return <fieldset className="space-y-2">
    <legend className="font-medium">{heading}</legend>
    <div className="flex flex-wrap gap-x-3 gap-y-2">{alertKinds.map(kind => <label key={kind} className="inline-flex items-center gap-1.5">
      <input type="checkbox" checked={events.includes(kind)} onChange={event => change({ channels,
        events: event.target.checked ? [...events, kind] : events.filter(value => value !== kind) })} />{label[kind]}
    </label>)}</div>
    <div className="flex flex-wrap gap-x-3 gap-y-2 text-xs text-muted-foreground"><span>Allow delivery by</span> {alertChannels.map(channel => <label key={channel} className="inline-flex items-center gap-1.5">
      <input type="checkbox" checked={channels.includes(channel)} onChange={event => change({ events,
        channels: event.target.checked ? [...channels, channel] : channels.filter(value => value !== channel) })} />{channelLabel[channel]}
    </label>)}</div>
  </fieldset>;
}
