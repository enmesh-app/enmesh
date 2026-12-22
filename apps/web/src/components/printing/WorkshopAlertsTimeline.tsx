import { useQuery } from "@tanstack/react-query";
import { Button } from "@enmesh/ui";
import type { PrinterEvent } from "@enmesh/shared";
import { apiFetch } from "../../lib/api.js";

export function WorkshopAlertsTimeline({ orgId, printerId, onOpenJob }: {
  orgId: string; printerId: string; onOpenJob: (jobId: string) => void;
}) {
  const timeline = useQuery({ queryKey: ["workshop-timeline", orgId, printerId],
    queryFn: () => apiFetch<{ items: PrinterEvent[] }>(`/api/v1/workshop/printers/${encodeURIComponent(printerId)}/timeline`),
    retry: false, refetchInterval: 15_000 });
  return <section aria-label="Printer timeline" className="space-y-2 rounded-lg border border-border p-3">
    <h3 className="font-semibold">Timeline</h3>
    {timeline.isPending && <p role="status" className="text-xs">Loading printer events…</p>}
    {timeline.isError && <p role="alert" className="text-xs text-destructive">Printer timeline is unavailable.</p>}
    {timeline.data?.items.length === 0 && <p className="text-xs text-muted-foreground">No observed events yet.</p>}
    {timeline.data && <ol className="max-h-56 space-y-1 overflow-y-auto">
      {timeline.data.items.map(event => <li key={event.id} className="flex min-w-0 items-center justify-between gap-2 border-t border-border py-1.5 text-xs first:border-t-0">
        <span className="min-w-0 [overflow-wrap:anywhere]"><strong className="capitalize">{event.kind.replaceAll("_", " ")}</strong>
          {event.filename && <> · {event.filename}</>} · <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time></span>
        {event.jobId && <Button size="sm" variant="ghost" className="shrink-0" aria-label={`Open job from ${new Date(event.at).toLocaleString()}`}
          onClick={() => onOpenJob(event.jobId!)}>Job</Button>}
      </li>)}
    </ol>}
  </section>;
}
