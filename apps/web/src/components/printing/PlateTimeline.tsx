import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@enmesh/ui";
import type { PlateRecord, WorkshopPrinter } from "@enmesh/shared";
import { api, type QueueItemDto } from "../../lib/api.js";
import { estimatePlates } from "./plate-timing.js";
import { queueItemName } from "./checklist.js";

const time = (value: number | string) => new Date(value).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

export function PlateTimeline({ orgId, rows, queue, printers, canWrite, open }: {
  orgId: string; rows: PlateRecord[]; queue: QueueItemDto[]; printers: WorkshopPrinter[]; canWrite: boolean;
  open: (item: QueueItemDto, row: PlateRecord) => void;
}) {
  const client = useQueryClient();
  const [remove, setRemove] = useState<string>();
  const change = useMutation({
    mutationFn: ({ row, action }: { row: PlateRecord; action: Parameters<typeof api.changePlate>[2] }) =>
      api.changePlate(row.id, row.version, action),
    onSettled: async () => { setRemove(undefined); await client.invalidateQueries({ queryKey: ["plate-plans", orgId] }); },
  });
  if (!rows.length) return null;
  const estimates = estimatePlates(rows, queue, Date.now());
  const byId = new Map(queue.map(q => [q.id, q]));
  const machines = new Map(printers.map(p => [p.id, p.profile.nickname || p.name]));
  return <section aria-label="Plate timeline" className="mt-4 rounded-xl border border-border bg-card">
    <div className="flex flex-wrap items-baseline justify-between gap-1 border-b border-border px-4 py-3">
      <h2 className="font-semibold">Plate timeline</h2>
      <p className="text-xs text-muted-foreground">All batches · Estimates only. Plans never start a print.</p>
    </div>
    {change.error && <p role="alert" className="p-2 text-sm text-destructive">{change.error.message}</p>}
    <ol className="max-h-96 divide-y divide-border overflow-y-auto">
      {rows.map((row, index) => {
        const p = row.plan;
        const item = byId.get(row.queueId);
        const dependency = p.prerequisite && byId.get(p.prerequisite);
        const estimate = estimates[index]!;
        return <li key={row.id} className="grid min-w-0 gap-2 px-4 py-3 text-sm lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-medium"><span className="mr-2 font-mono text-xs text-muted-foreground">{String(index + 1).padStart(2,"0")}</span>
              {row.filename ?? "Unavailable source"} · {row.plateName} × {item?.quantity ?? "?"}</p>
            <p className="text-xs text-muted-foreground">{p.printerId ? machines.get(p.printerId) ?? "Check printer" : "No printer"} · {p.material || "Material unknown"}
              {p.minutes && ` · ${p.minutes} min each`}{item?.build && ` · ${item.build.name}`}</p>
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-medium">{"finish" in estimate ? `Estimated finish ${time(estimate.finish)}` : estimate.reason}</p>
            {(p.startAfter || p.startBefore) && <p className="text-xs">Start {p.startAfter && "after " + time(p.startAfter)} {p.startBefore && "by " + time(p.startBefore)}</p>}
            {p.prerequisite && <p className="text-xs">After {dependency ? queueItemName(dependency) + " · " + dependency.status : "missing item"}</p>}
            {row.reasons.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{row.reasons.join(" ")}</p>}
          </div>
          {canWrite && <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" variant="outline" disabled={!item} onClick={() => item && open(item, row)}>Review</Button>
            <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ row, action: p.hold ? "resume" : "hold" })}>{p.hold ? "Release" : "Hold"}</Button>
            {(["up","down"] as const).map(action => <Button key={action} size="icon" variant="ghost"
              aria-label={`Move ${row.filename} ${row.plateName} ${action}`}
              disabled={change.isPending || index === (action === "up" ? 0 : rows.length - 1)}
              onClick={() => change.mutate({ row, action })}>
              {action === "up" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}</Button>)}
            {remove === row.id ? <>
              <Button size="sm" variant="danger" disabled={change.isPending} onClick={() => change.mutate({row, action:"delete"})}>Delete plan only</Button>
              <Button size="sm" variant="ghost" onClick={() => setRemove(undefined)}>Cancel</Button>
            </> : <Button size="sm" variant="ghost" onClick={() => setRemove(row.id)}>Remove</Button>}
          </div>}
        </li>;
      })}
    </ol>
  </section>;
}
