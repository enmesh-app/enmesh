import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { WorkshopRule as Rule, WorkshopRulePreview as Preview, WorkshopRulesBoard as Data } from "@enmesh/shared";
import { Button, Input } from "@enmesh/ui";
import { apiFetch } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";

const base = "/api/v1/workshop-rules";

export function WorkshopRules({ orgId, canManage, groups }: { orgId: string; canManage: boolean; groups: string[] }) {
  const list = useQuery({ queryKey: ["workshop-rules", orgId], queryFn: () => apiFetch<Data>(base),
    enabled: canManage, refetchInterval: 30_000 });
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Rule["kind"]>("bed-cooled");
  const [group, setGroup] = useState("");
  const [threshold, setThreshold] = useState("35");
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const data = list.data;
  async function change(action: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await action(); await list.refetch(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update rules."); }
    finally { setBusy(false); }
  }
  if (!canManage) return <p className="text-sm text-muted-foreground">Ask an owner or admin to manage workshop rules.</p>;
  return <section aria-label="Workshop rules" className="space-y-5">
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-lg font-semibold">Workshop rules</h2>
          <p className="mt-1 text-sm text-muted-foreground">Turn observations into reminders and tasks. Rules never control a printer.</p></div>
        {canManage && <Button type="button" variant={data?.enabled ? "outline" : undefined} disabled={busy || !data}
          onClick={() => void change(() => apiFetch(base + "/settings", { method: "PUT",
            body: JSON.stringify({ enabled: !data?.enabled }) }))}>{data?.enabled ? "Turn off all rules" : "Turn on rules"}</Button>}
      </div>
      {list.isPending && <p role="status" className="mt-3 text-sm">Loading rules…</p>}
      {list.isError && <p role="alert" className="mt-3 text-sm text-destructive">Could not load rules.</p>}
      {data && <p className="mt-3 text-sm">{data.enabled ? "Rules are on" : "Rules are off"}</p>}
    </div>
    {canManage && <form className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-5" onSubmit={event => {
      event.preventDefault();
      void change(async () => {
        await apiFetch(base, { method: "POST", body: JSON.stringify({ name: name.trim(), kind,
          group: kind === "bed-cooled" ? group || null : null, threshold: Number(threshold) }) });
        setName(""); setPreviews({});
      });
    }}>
      <h2 className="sm:col-span-2 text-lg font-semibold">Add a rule</h2>
      <label className="grid gap-1 text-sm">Name<Input aria-label="Rule name" value={name} maxLength={80}
        onChange={event => setName(event.target.value)} required /></label>
      <PrintSelect label="When" value={kind} options={[{ value: "bed-cooled", label: "Printer bed cools" },
        { value: "low-stock", label: "Spool stock is low" }]} onChange={value => {
          setKind(value as Rule["kind"]); setThreshold(value === "bed-cooled" ? "35" : "100");
        }} />
      {kind === "bed-cooled" && <PrintSelect label="Printer group" value={group ? "group:" + group : "all"}
        options={[{ value: "all", label: "All available printers" }, ...groups.map(value => ({ value: "group:" + value, label: value }))]}
        onChange={value => setGroup(value === "all" ? "" : value.slice(6))} />}
      <label className="grid gap-1 text-sm">{kind === "bed-cooled" ? "At or below (°C)" : "At or below (grams)"}
        <Input type="number" aria-label="Rule threshold" min="1" max="10000" step="1" value={threshold}
          onChange={event => setThreshold(event.target.value)} required /></label>
      <div className="sm:col-span-2"><Button type="submit" disabled={busy || !name.trim() || !threshold || Number(threshold) <= 0}>Add rule</Button></div>
    </form>}
    {data?.rules.map(rule => <article key={rule.id} className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2"><div>
        <h3 className="font-semibold">{rule.name}</h3>
        <p className="text-sm text-muted-foreground">{rule.kind === "bed-cooled" ?
          `Bed at or below ${rule.threshold} °C · ${rule.group || "All printers"}` : `Stock at or below ${rule.threshold} g`}</p>
      </div>{canManage && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => void change(async () => {
            const result = await apiFetch<Preview>(base + "/" + rule.id + "/preview", { method: "POST", body: "{}" });
            setPreviews(current => ({ ...current, [rule.id]: result }));
          })}>Test rule</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy}
          onClick={() => void change(async () => { await apiFetch(base + "/" + rule.id, { method: "DELETE", body: "{}" }); setPreviews({}); })}>Remove</Button>
      </div>}</div>
      {previews[rule.id] && <div aria-live="polite" className="grid gap-3 rounded-lg bg-muted p-3 text-sm sm:grid-cols-2">
        <p className="sm:col-span-2 text-muted-foreground">{rule.kind === "bed-cooled"
          ? "When an idle bed cools to " + rule.threshold + " °C or lower, Hub would add one reminder for that printer."
          : "When stock drops to " + rule.threshold + " g or less, Hub would add one task for that spool."} This test saves no results.</p>
        <div><h4 className="font-medium">Affected · {previews[rule.id]?.affected.length}</h4><ul>{previews[rule.id]?.affected.map(x =>
          <li key={x.id}>{x.name}</li>)}</ul></div>
        <div><h4 className="font-medium">Excluded · {previews[rule.id]?.excluded.length}</h4><ul>{previews[rule.id]?.excluded.map(x =>
          <li key={x.id}>{x.name} · {x.reason}</li>)}</ul></div>
      </div>}
    </article>)}
    {data && <section className="rounded-xl border border-border bg-card p-4 sm:p-5"><h2 className="text-lg font-semibold">Recent results</h2>
      {!data.results.length && <p className="mt-2 text-sm text-muted-foreground">No reminders or tasks yet.</p>}
      <ul className="mt-3 space-y-2">{data.results.map(result => <li key={result.seq} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
        <div className="min-w-0 [overflow-wrap:anywhere]"><span>{result.name} · {result.targetName}</span>
          <p className="text-xs text-muted-foreground">{result.kind === "bed-cooled" ? "Reminder" : "Task"} · {result.status} · {new Date(result.createdAt).toLocaleString()}</p></div>
        {canManage && result.status === "open" && <Button size="sm" variant="outline" disabled={busy}
          onClick={() => void change(() => apiFetch(base + "/results/" + result.seq + "/complete", { method: "POST", body: "{}" }))}>Complete</Button>}
      </li>)}</ul>
    </section>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
