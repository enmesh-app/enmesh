import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Allocation, type Build, type HardwareChange, type HardwareItem } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Choice, field } from "./fields.js";
import { api } from "../../lib/api.js";

export function useHardware(orgId: string) {
  const client = useQueryClient();
  const queryKey = ["hardware", orgId];
  const query = useQuery({ queryKey, queryFn: () => api.hardware(orgId) });
  const change = useMutation({
    mutationFn: (input: HardwareChange) => api.changeHardware(orgId, input),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  return { items: query.data?.items ?? [], history: query.data?.history ?? [],
    loading: query.isLoading, error: query.error ?? change.error, change };
}
export type Hardware = ReturnType<typeof useHardware>;

function StockForm({ hardware, item }: { hardware: Hardware; item?: HardwareItem }) {
  const [editing, edit] = useState(false);
  const { change } = hardware;
  if (!editing) return <Button size="sm" variant="outline" onClick={() => edit(true)}>{item ? "Update count" : "Add stock"}</Button>;
  return <form className="flex min-w-0 flex-wrap items-end gap-2 text-xs" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const onHand = Number(data.get("onHand"));
    change.mutate(item ? { action: "count", stockId: item.id, revision: item.revision, onHand } :
      { action: "create", name: String(data.get("name")), onHand }, { onSuccess: () => edit(false) });
  }}>
    {!item && <label className="min-w-0 flex-1 basis-36">Stock name
      <input className={field} name="name" required maxLength={250} placeholder="M3 brass inserts" />
    </label>}
    <label className="w-28">On hand
      <input className={field} type="number" min={0} max={2147483647} name="onHand" defaultValue={item?.onHand} required />
    </label>
    <Button type="submit" size="sm" disabled={change.isPending}>Save count</Button>
    <Button type="button" size="sm" variant="ghost" onClick={() => edit(false)}>Cancel</Button>
  </form>;
}

const actions = { create: "Added", count: "Set count", reserve: "Requested", release: "Released request" };
export function HardwarePanel({ hardware, canWrite }: { hardware: Hardware; canWrite: boolean }) {
  const { items, history, error, loading } = hardware;
  const shopping = items.filter(item => item.missing > 0);
  return <details className="min-w-0 shrink-0 rounded-xl border border-border bg-card px-4 text-sm [overflow-wrap:anywhere]">
    <summary className="cursor-pointer py-3 font-semibold">Shared hardware
      <span className="ml-2 text-xs font-normal text-primary">{loading ? "Loading…" : error ? "Needs review" :
        shopping.length ? `Shopping list · ${shopping.length} ${shopping.length === 1 ? "item" : "items"}` : "Shopping list"}</span>
    </summary>
    <div className="grid min-w-0 gap-3 pb-4">
      {error && <p role="alert">{error.message}</p>}
      <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
        <h4 className="font-semibold">Shopping list across builds</h4>
        {!loading && !error && !shopping.length && <p className="text-xs text-muted-foreground">No shortages for shared requests.</p>}
        {shopping.map(item => <div key={item.id} className="mt-2 flex justify-between gap-3">
          <span>{item.name}</span><span className="shrink-0 font-mono text-primary">Buy {item.missing}</span>
        </div>)}
      </div>
      <p className="text-xs text-muted-foreground">Add each stock item once. Request it under Hardware in a build guide. Hub fills requests in order. Count only shared pieces, including reservations.</p>
      {canWrite && <div><StockForm hardware={hardware} /></div>}
      {items.map(item => <div className="grid min-w-0 gap-2 border-t border-border pt-3" key={item.id}>
        <div className="font-medium">{item.name}</div>
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {([["On hand", item.onHand], ["Reserved", item.reserved], ["Available", item.available], ["Missing", item.missing]] as const)
            .map(([title, count]) => <div key={title} className="rounded-md bg-muted/50 px-3 py-2">
              <div className="text-muted-foreground">{title}</div>
              <span className={title === "Missing" && count ? "font-mono text-amber-500" : "font-mono"}>{count}</span>
            </div>)}
        </div>
        {item.requests.map(row => <p key={row.id} className="text-xs">{row.project} / {row.build} · {row.item} · {row.reserved} of {row.requested} reserved · {row.missing} missing</p>)}
        {canWrite && <div><StockForm key={item.revision} hardware={hardware} item={item} /></div>}
      </div>)}
      {!!history.length && <details className="border-t border-border pt-2">
        <summary className="cursor-pointer text-xs font-medium">Recent activity · {history.length}</summary>
        <ol className="max-h-60 divide-y divide-border overflow-y-auto text-xs">
          {history.map(({ id, actor, createdAt, event }) => <li key={id} className="py-2">
            <p>{actions[event.action]} · {event.name} × {event.quantity}{event.build && ` · ${event.project} / ${event.build} · ${event.item}`}</p>
            <p className="text-muted-foreground">{actor} · {new Date(createdAt).toLocaleString()}</p>
          </li>)}
        </ol>
      </details>}
    </div>
  </details>;
}

export function WorkspaceHardware({ orgId, canWrite }: { orgId: string; canWrite: boolean }) {
  const hardware = useHardware(orgId);
  return <HardwarePanel hardware={hardware} canWrite={canWrite} />;
}

export function ReserveHardware({ hardware, modelSetId, build, requirementId, requested, held, disabled }: {
  hardware: Hardware; modelSetId: string; build: Build; requirementId: string;
  requested?: number; held?: Allocation; disabled: boolean;
}) {
  const [stockId, select] = useState("");
  const { items, change } = hardware;
  const item = items.find(row => row.id === (held?.stockId ?? stockId));
  const busy = disabled || change.isPending;
  if (held) return <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
    <p className="text-primary">{item?.name} · {held.reserved} of {held.requested} reserved · {held.missing} missing</p>
    {!disabled && <Button size="sm" variant="outline" disabled={busy}
      onClick={() => change.mutate({ action: "release", requestId: held.id })}>Release request</Button>}
  </div>;
  if (!requested || disabled || hardware.loading) return null;
  if (!items.length) return <p className="text-xs text-muted-foreground">To reserve pieces, add stock under Shared hardware above.</p>;
  return <div className="grid min-w-0 gap-2 rounded-lg bg-muted/40 p-2 text-xs">
    <Choice label="Shared stock" empty="Choose stock" value={stockId} onChange={select} disabled={busy}
      options={items.map(row => [row.id, row.name + " · " + row.available + " available"])} />
    {item && <div className="flex flex-wrap items-center gap-3">
      <Button size="sm" disabled={busy} onClick={() => change.mutate({ action: "reserve", modelSetId, buildId: build.id,
        requirementId, revision: build.revision, stockId })}>Request {requested}</Button>
      <span>{Math.min(item.available, requested)} available now · {Math.max(0, requested - item.available)} to buy</span>
    </div>}
  </div>;
}
