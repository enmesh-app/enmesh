import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from "@enmesh/ui";
import type { ReviewPrinterJob, WorkshopJob, WorkshopPrinter } from "@enmesh/shared";
import { api, apiFetch, type QueueItemDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { queueItemName } from "./checklist.js";
import { WorkshopAlertsTimeline } from "./WorkshopAlertsTimeline.js";
import { WorkshopCamera } from "./WorkshopCamera.js";

export function PrinterJobReview({ orgId, printer, queue, canWrite, canManage = false, focusJobId, onClose, onBuild }: {
  orgId: string; printer: WorkshopPrinter; queue: QueueItemDto[]; canWrite: boolean; canManage?: boolean; focusJobId?: string;
  onClose: () => void; onBuild: (modelSetId: string, buildId: string, name: string) => void;
}) {
  const client = useQueryClient();
  const [limit, setLimit] = useState(30);
  const [selected, setSelected] = useState<WorkshopJob | null>(null);
  const [queueId, setQueueId] = useState("none");
  const [plateVersion, setPlateVersion] = useState("none");
  const plans = useQuery({ queryKey: ["plate-plans", orgId], queryFn: api.plateBoard, enabled: queueId !== "none" });
  const matching = plans.data?.items.filter(r => r.queueId === queueId && r.plan.printerId === printer.id && r.reviewed) ?? [];
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ReviewPrinterJob["outcome"] | null>(null);
  const [activeJobId, setActiveJobId] = useState(focusJobId);
  const exact = useQuery({ queryKey: ["printer-job", orgId, printer.id, activeJobId],
    queryFn: () => apiFetch<WorkshopJob>(`/api/v1/workshop/printers/${encodeURIComponent(printer.id)}/jobs/${encodeURIComponent(activeJobId!)}`),
    enabled: Boolean(activeJobId), retry: false });
  const jobs = useQuery({
    queryKey: ["printer-jobs", orgId, printer.id, limit],
    queryFn: async () => {
      const items: WorkshopJob[] = [];
      let hasMore = true;
      while (items.length < limit && hasMore) {
        const next = await api.printerJobs(printer.id, items.length);
        items.push(...next.items);
        hasMore = next.hasMore && next.items.length > 0;
      }
      return { items, hasMore };
    },
    retry: false,
  });
  const review = useMutation({
    mutationFn: async () => {
      if (!selected || !outcome) throw new Error("Choose a result.");
      const target = queue.find(item => item.id === queueId);
      if (queueId !== "none" && target?.dispatchVersion !== selectedVersion) throw new Error("The queue item changed.");
      const input: ReviewPrinterJob = target && outcome !== "ignored"
        ? { outcome, queueId: target.id, version: target.dispatchVersion, expectedLastSeenAt: selected.lastSeenAt,
            plateVersion: outcome === "done" && plateVersion !== "none" ? plateVersion : undefined }
        : { outcome, expectedLastSeenAt: selected.lastSeenAt };
      return api.reviewPrinterJob(selected.id, input);
    },
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["printer-jobs", orgId, printer.id] }),
        client.invalidateQueries({ queryKey: ["printer-job", orgId, printer.id] }),
        client.invalidateQueries({ queryKey: ["print-queue", orgId] }),
        client.invalidateQueries({ queryKey: ["workshop", orgId] }),
      ]);
      setSelected(null);
      setQueueId("none");
      setPlateVersion("none");
      setSelectedVersion(null);
      setOutcome(null);
    },
  });
  const candidates = queue.filter(item => item.status === "printing" &&
    !["sending", "unknown"].includes(item.dispatchState ?? "") &&
    (!item.dispatchPrinterId || item.dispatchPrinterId === printer.id) && item.quantity === 1);
  function inspect(job: WorkshopJob) {
    review.reset();
    setSelected(job);
    setQueueId("none");
    setPlateVersion("none");
    setSelectedVersion(null);
    setOutcome(null);
  }
  return <Dialog open onOpenChange={open => { if (!open && !review.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] min-w-0 max-w-3xl space-y-3 overflow-y-auto p-5">
      <DialogTitle className="break-words pr-10">{printer.profile.nickname || printer.name} · Job history</DialogTitle>
      <DialogDescription>Check the part before you record a result. An idle printer does not confirm that a job finished.</DialogDescription>
      {activeJobId && !selected && <div className="flex items-center gap-2 rounded-lg border border-teal-500/30 bg-teal-500/5 p-2 text-xs">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">Linked print</span>
        <Button size="sm" variant="ghost" onClick={() => setActiveJobId(undefined)}>Show all history</Button>
      </div>}
      {exact.isPending && activeJobId && <p role="status" className="text-sm">Loading the linked job…</p>}
      {exact.isError && activeJobId && <p role="alert" className="text-sm text-destructive">This job is unavailable or you do not have access.</p>}
      {!activeJobId && jobs.isPending && <p role="status" className="text-sm">Loading printer history…</p>}
      {!activeJobId && jobs.isError && <p role="alert" className="text-sm">Printer history is unavailable. Try again later.</p>}
      {!activeJobId && jobs.data?.items.length === 0 && <p className="text-sm">No observed jobs yet.</p>}
      {(jobs.data || exact.data) && <div className="grid min-w-0 gap-3">
        <ul className="grid min-w-0 gap-2" aria-label="Observed jobs">
          {(selected ? [selected] : activeJobId ? exact.data ? [exact.data] : [] : jobs.data?.items ?? []).map(job => <li key={job.id} className="min-w-0 rounded-lg border border-border p-3 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="break-all font-medium">{job.filename || "Unnamed job"}</p>
                <p className="text-xs text-muted-foreground">Device report · {job.state} · Last seen <time dateTime={job.lastSeenAt}>{new Date(job.lastSeenAt).toLocaleString()}</time></p>
                <p className="text-xs text-muted-foreground">Started <time dateTime={job.startedAt}>{new Date(job.startedAt).toLocaleString()}</time></p>
              </div>
              {job.reviewedAt ? <span className="text-xs text-muted-foreground">Operator review · {job.outcome}</span>
                : canWrite && !selected && job.state !== "printing" && job.state !== "paused" && <Button size="sm" variant="outline" onClick={() => inspect(job)}>Review result</Button>}
            </div>
            {job.build && <Button size="sm" className="max-w-full" variant="ghost" onClick={() => onBuild(job.build!.modelSetId, job.build!.buildId, job.build!.name)}>
              <span className="truncate">Open build · {job.build.name}</span>
            </Button>}
            <p className="text-xs text-muted-foreground">{[job.setup.nozzle, job.setup.material, job.setup.enclosure, job.setup.firmware].filter(Boolean).join(" · ")}</p>
            {["nozzle", "firmware", "material", "enclosure"].map(field => {
              const key = field as "nozzle" | "firmware" | "material" | "enclosure";
              const before = job.setup[key], after = printer.profile[key];
              return before && after && before !== after
                ? <p key={field} className="text-xs text-amber-700 dark:text-amber-300">Printer changed · {field}: {before} → {after}</p>
                : null;
            })}
          </li>)}
        </ul>
        {!selected && !activeJobId && jobs.data?.hasMore && <Button variant="outline" onClick={() => setLimit(value => value + 30)}>Load older jobs</Button>}
      </div>}
      {!selected && <WorkshopAlertsTimeline orgId={orgId} printerId={printer.id} onOpenJob={setActiveJobId} />}
      {!selected && <WorkshopCamera orgId={orgId} printer={printer} canManage={canManage} />}
      {selected && canWrite && <div className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-sm [overflow-wrap:anywhere]">
        <h3 tabIndex={-1} ref={focusReview} className="font-semibold focus:outline-none">Review {selected.filename || "unnamed job"}</h3>
        <p>Choose a queue item only after confirming it is this exact print. Matching names alone is not enough.</p>
        <PrintSelect label="Queue item for this job" value={queueId}
          onChange={value => { setQueueId(value); setPlateVersion("none"); setSelectedVersion(queue.find(item => item.id === value)?.dispatchVersion ?? null); review.reset(); }} disabled={review.isPending}
          options={[{ value: "none", label: "No queue item" }, ...candidates.map(item =>
            ({ value: item.id, label: (item.build ? item.build.name + " · " + item.build.plate : queueItemName(item)) + " · " + item.id.slice(0, 8) }))]} />
        {outcome === "done" && matching.length > 0 && <label className="grid gap-1">Which setup did you use?
          <PrintSelect label="Confirmed plate setup" value={plateVersion} onChange={setPlateVersion} disabled={review.isPending}
            options={[{ value: "none", label: "No confirmed setup" }, ...matching.map(r => ({
              value: r.version, label: [r.filename, r.plateName, r.plan.process, r.plan.sliceSha256?.slice(0, 8)].filter(Boolean).join(" · "),
            }))]} />
        </label>}
        {queueId === "none" && <p>Recording a standalone result will not complete a build or count usable parts.</p>}
        {queueId !== "none" && <p>This result will update the selected queue item. Review usable parts in the build guide.</p>}
        {queueId !== "none" && queue.find(item => item.id === queueId)?.dispatchVersion !== selectedVersion &&
          <p role="alert">The queue item changed. Close this review and check the current print.</p>}
        {review.isError && <p role="alert">The job changed or the result could not be saved. Refresh and review it again.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => setSelected(null)}>Cancel</Button>
          {(["done", "failed", "ignored"] as const).map(value => <Button key={value} size="sm"
            variant={outcome === value ? "primary" : "outline"} disabled={review.isPending} aria-pressed={outcome === value}
            onClick={() => setOutcome(value)}>{value === "done" ? "Succeeded" : value === "failed" ? "Failed" : "Ignore"}</Button>)}
          <Button size="sm" disabled={!outcome || review.isPending || (outcome === "ignored" && queueId !== "none") ||
            (queueId !== "none" && queue.find(item => item.id === queueId)?.dispatchVersion !== selectedVersion)}
            onClick={() => review.mutate()}>Save review</Button>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}

function focusReview(heading: HTMLHeadingElement | null) {
  heading?.focus();
}
