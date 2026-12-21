import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { eventKind, eventScope, WorkshopEventKind, workshopEventPath, type WorkshopHooks } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { api, apiFetch } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

const names = { "bed-cooled": "Bed cooled", "low-stock": "Low stock" };
const hooksPath = workshopEventPath + "/webhooks";

export function WorkshopConnections({ orgId }: { orgId: string }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<WorkshopEventKind>("bed-cooled");
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ key: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keys = useQuery({ queryKey: ["api-keys", orgId, "workshop"], queryFn: api.listApiKeys });
  const hooks = useQuery({ queryKey: ["workshop-hooks", orgId], queryFn: () => apiFetch<WorkshopHooks>(hooksPath),
    refetchInterval: 30_000 });
  const subscriptions = keys.data?.items.filter(k => eventKind(k.scopes)) ?? [];

  async function change(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await Promise.all([client.invalidateQueries({ queryKey: ["api-keys"] }),
        client.invalidateQueries({ queryKey: ["workshop-hooks", orgId] })]);
    } catch {
      setError("Could not update the connection. Refresh to check its current state.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="grid min-w-0 gap-4" aria-label="Workshop connections">
    <div>
      <h2 className="text-lg font-semibold">Connections</h2>
      <p className="text-sm text-muted-foreground">Send rule results to a home dashboard. Each connection gets one type of event and cannot control a printer.</p>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
      <div className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
        <div><h3 className="font-semibold">Read an event feed</h3>
          <p className="mt-1 text-muted-foreground">The feed includes past results. Save the last event ID to pick up after an outage.</p>
        </div>
        {issued ? <div role="status" className="grid gap-2 rounded-lg bg-muted p-3">
          <strong>Save this key now. Hub shows it once.</strong>
          <code className="select-all break-all text-xs">{issued.key}</code>
          <Button size="sm" variant="outline" onClick={() => setIssued(null)}>Hide key</Button>
        </div> : <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (busy || !name.trim()) return;
          void change(async () => {
            // Do not put a new bearer token in the query or mutation cache.
            const key = await api.createApiKey(name.trim(), [eventScope(kind)]);
            setIssued({ key: key.key, id: key.id });
            setName("");
          });
        }}>
          <label className="grid gap-1">Connection name<input required maxLength={120} placeholder="Workshop dashboard"
            className="h-9 min-w-0 rounded-md border border-border bg-background px-3"
            disabled={busy} value={name} onChange={e => setName(e.target.value)} /></label>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1"><p className="mb-1">Event</p>
              <PrintSelect label="Event type" value={kind} onChange={v => setKind(WorkshopEventKind.parse(v))}
                options={WorkshopEventKind.options.map(value => ({ value, label: names[value] }))} disabled={busy} />
            </div>
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>Create read key</Button>
          </div>
        </form>}
        <code className="break-all text-xs text-muted-foreground">GET {workshopEventPath}?after=0</code>
        {keys.isError && <p role="alert">Could not load keys.</p>}
        {subscriptions.map(k => <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="min-w-0 [overflow-wrap:anywhere]"><strong>{k.name}</strong>
            <p className="text-xs text-muted-foreground">{names[eventKind(k.scopes)!]} · {k.keyPrefix}…</p>
          </div>
          <Button variant="outline" size="sm" disabled={busy} aria-label={"Revoke " + k.name}
            onClick={() => void change(async () => {
              await api.revokeApiKey(k.id);
              if (issued?.id === k.id) setIssued(null);
            })}>Revoke</Button>
        </div>)}
      </div>
      <div className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
        <h3 className="font-semibold">Send a webhook</h3>
        <p className="text-muted-foreground">The alert relay receives your account email, the printer or spool name, identifiers and time for new results.</p>
        {hooks.isError && <p role="alert">Could not load webhooks.</p>}
        {hooks.data && !hooks.data.available && <p className="rounded-lg bg-muted p-3">Set up the HTTPS alert relay on the Hub server to enable webhooks. Event feeds work without it.</p>}
        {hooks.data && WorkshopEventKind.options.map(value => {
          const active = hooks.data.items.find(h => h.kind === value);
          return <div key={value} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div>{names[value]}<p className="text-xs text-muted-foreground">{!active ? "Off" : active.delivery
              ? "Last delivery · " + active.delivery + (active.attemptedAt ? " · " + new Date(active.attemptedAt).toLocaleString() : "")
              : "Waiting for a new result"}</p></div>
            <Button size="sm" variant="outline" aria-label={names[value] + " webhook"} aria-pressed={!!active}
              disabled={busy || (!hooks.data.available && !active)}
              onClick={() => void change(async () => { await apiFetch(hooksPath, {
                method: "PUT", body: JSON.stringify({ kind: value, enabled: !active }),
              }); })}>{active ? "Turn off" : "Turn on"}</Button>
          </div>;
        })}
      </div>
    </div>
  </section>;
}
