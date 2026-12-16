import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { reviewSources, BuildPlanSchema, type Build, type BuildPlan, type CopyBuild, type ProjectData, currentSources, type Evidence, type GuideData } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from "@enmesh/ui";
import { api } from "../lib/api.js";

import { Citation } from "./guide/Citation.js";
import { Corrections } from "./guide/Corrections.js";
import { ResumeCard } from "./guide/ResumeCard.js";
import { SourceReview } from "./guide/SourceReview.js";
import { PlateHistory } from "./guide/PlateHistory.js";
import { StudioReviews } from "./guide/StudioReviews.js";
import { HardwarePanel, useHardware } from "./guide/Hardware.js";
import { Workbench } from "./guide/Workbench.js";
import { FeatureComparison } from "./guide/FeatureComparison.js";
import { Choice, field } from "./guide/fields.js";
import { PlanReview, type DraftTarget } from "./guide/PlanReview.js";
import { CopyPlan } from "./guide/CopyPlan.js";

function SourceRow({ entry }: { entry: Evidence }) {
  const { item } = entry;
  return (
    <li className="grid min-w-0 gap-1 py-3" style={{ paddingLeft: "depth" in item && item.kind !== "heading" ? Math.min(item.depth ?? 0, 5) * 10 : 0 }}>
      <div className={item.kind === "heading" || item.kind === "folder" ? "font-semibold" : ""}>
        {item.kind === "bullet" ? "• " : item.kind === "number" ? "Step · " : null}
        {"folder" in item && item.folder && <span className="text-muted-foreground">{item.folder} / </span>}
        {item.text}
      </div>
      {"links" in item && item.links?.map((link, index) =>
        <a key={index} target="_blank" rel="noreferrer" className="text-primary underline" href={link.url}>{link.label}</a>)}
      {item.kind === "reply" && item.reviewContext &&
        <p className="rounded border border-amber-500/40 p-2 text-xs">Review this reply. {item.question ?
          "Question for context only: " + item.question : "The direct question is unclear or missing."}</p>}
      <Citation entry={entry} />
    </li>
  );
}

const labels = { profiles: "Print profiles", description: "Description", files: "Listed on site", replies: "Designer replies" };
export function SourceLibrary({ data }: { data: GuideData }) {
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <h3 className="font-semibold">Project sources</h3>
      {currentSources(data.records).map(({ section, coverage, entries }) => (
        <details key={section} className="rounded-lg border border-border px-3">
          <summary className="cursor-pointer py-3">
            {labels[section]} · {entries.length}
            <span className="ml-2 text-xs text-muted-foreground">{coverage ?? "Not captured"}</span>
          </summary>
          {coverage !== "complete" && coverage !== "empty" &&
            <p className="pb-2 text-xs text-muted-foreground">Some information can be missing. Open this section on the site and save it again with Capture. Hub keeps earlier entries.</p>}
          <ol className="divide-y divide-border">{entries.map(entry => <SourceRow key={entry.item.id} entry={entry} />)}</ol>
        </details>
      ))}
      <details className="rounded-lg border border-border px-3">
        <summary className="cursor-pointer py-3">Available in Hub · {data.files.length}</summary>
        <ul className="divide-y divide-border">{data.files.map(file => <li key={file.id} className="py-2">{file.path || file.filename}</li>)}</ul>
      </details>
    </div>
  );
}

export function ProjectGuide({ orgId, id, name, onClose, canWrite, buildId, studio }: {
  buildId?: string;
  studio?: string;
  orgId: string; id: string; name: string; onClose: () => void; canWrite: boolean;
}) {
  const client = useQueryClient();
  const key = ["guide", orgId, id];
  const query = useQuery({ queryKey: key, queryFn: () => api.guide(id), refetchOnMount: "always", refetchOnWindowFocus: false });
  const [selected, setSelected] = useState(buildId ?? "");
  const [nameInput, setNameInput] = useState("");
  const [draft, setDraft] = useState<DraftTarget>();
  const [copy, setCopy] = useState<Build>();
  const data = query.data;
  const active = data?.builds.find(b => b.id === selected) ?? data?.builds[0];
  const write = useMutation({
    mutationFn: (build: Omit<Build, "updatedAt"> | CopyBuild) => "sourceId" in build ?
      api.copyBuild(id, build) : api.saveBuild(id, build),
    onSuccess: (saved, input) => {
      client.setQueryData<ProjectData>(key, old => old && ({ ...old, builds: [saved, ...old.builds.filter(b => b.id !== saved.id)] }));
      void client.invalidateQueries({ queryKey: ["recent-builds", orgId] });
      setSelected(saved.id);
      setNameInput("");
      setDraft(undefined);
      setCopy(undefined);
      if ("sourceId" in input) void client.invalidateQueries({ queryKey: key });
    },
  });
  const review = data && active ? reviewSources(data, active.plan) : undefined;
  const current = review?.current ?? data;
  const attempts = data?.attempts?.filter(row => row.buildId === active?.id) ?? [];
  const hardware = useHardware(orgId);
  const held = hardware.items.flatMap(item => item.requests.filter(row => row.modelSetId === id && row.buildId === active?.id));
  const editor = active && current ? { data: current, plan: active.plan, held, disabled: !canWrite || write.isPending,
    save: (plan: BuildPlan, onSaved?: () => void) => write.mutate({ id: active.id, revision: active.revision, plan }, { onSuccess: onSaved }) } : undefined;
  return (
    <Dialog open onOpenChange={open => { if (!open && !write.isPending && !hardware.change.isPending) onClose(); }}>
      <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col gap-4 overflow-hidden p-4 sm:max-w-3xl sm:p-6">
        <div className="min-w-0 shrink-0 pr-6">
          <DialogTitle className="truncate">{name}</DialogTitle>
          <DialogDescription>Build guide</DialogDescription>
          {hardware.error && <p role="alert" className="text-sm text-destructive">{hardware.error.message}</p>}
          {write.error && <p role="alert" className="text-sm text-destructive">{write.error.message}</p>}
        </div>
        {draft && canWrite && <PlanReview target={draft} busy={write.isPending}
          cancel={() => { write.reset(); setDraft(undefined); }} save={build => write.mutate(build)} />}
        {copy && data && canWrite && <CopyPlan source={copy} files={data.files} busy={write.isPending}
          cancel={() => { write.reset(); setCopy(undefined); }} save={input => write.mutate(input)} />}
        <div className={(draft || copy) && canWrite ? "hidden" : "grid min-h-0 min-w-0 gap-5 overflow-y-auto px-1 pb-1 [overflow-wrap:anywhere]"}>
          {query.isLoading && <p role="status">Loading sources…</p>}
          {query.error && <p role="alert">{query.error.message}</p>}
          {current && <>
            {active && <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 basis-48">
                <Choice label="Named build" value={active.id} disabled={write.isPending}
                  options={data!.builds.map(b => [b.id, b.plan.name])} onChange={setSelected} />
              </div>
              {canWrite && <Button variant="outline" disabled={write.isPending} onClick={() => {
                write.reset();
                setCopy(active);
              }}>Copy plan</Button>}
            </div>}
            {active && data && editor && review && <>
              <ResumeCard key={active.id} editor={editor} build={active} attempts={attempts} changes={review.changes.length} />
              {canWrite && <Button variant="outline" disabled={write.isPending} onClick={() =>
                setDraft({ data: current, build: active, name: active.plan.name, pending: review.changes.length })}>
                Review plan suggestions
              </Button>}
              <StudioReviews key={"studio-" + active.id + active.revision} editor={editor} studio={studio} />
              <SourceReview key={"changes-" + active.id} editor={editor} all={data} builds={data.builds} review={review} />
            </>}
            <Corrections key={active?.id} data={current} editor={editor} />
            {editor && active && <>
              <HardwarePanel hardware={hardware} canWrite={canWrite} />
              <Workbench key={active.id + active.revision} editor={editor} attempts={attempts}
                hardware={hardware} build={active} modelSetId={id} />
              <PlateHistory key={"plates-" + active.id} model={id} orgId={orgId} editor={editor} attempts={attempts} build={active} />
              <FeatureComparison key={active.id} editor={editor} />
            </>}
            {canWrite && <details open={!active} className="text-sm">
              <summary className="cursor-pointer font-semibold">New build</summary>
              <form className="mt-2 flex flex-wrap gap-2" onSubmit={event => {
                event.preventDefault();
                if (!nameInput.trim()) return;
                write.mutate({ id: crypto.randomUUID(), revision: 0,
                  plan: BuildPlanSchema.parse({ name: nameInput, baseline: data?.records.at(-1)?.version ?? 0 }) });
              }}>
                <input aria-label="Build name" placeholder="Build name" className={field + " flex-1 basis-44"}
                  required maxLength={250} value={nameInput} onChange={event => setNameInput(event.target.value)} />
                <Button disabled={write.isPending} onClick={() => setDraft({ data: data!, name: nameInput })}>Draft build plan</Button>
                <Button variant="outline" type="submit" disabled={write.isPending}>Create build</Button>
              </form>
            </details>}
            <SourceLibrary data={current} />
          </>}
          <p className="text-xs text-muted-foreground">Model Set ID for Capture · <code className="select-all">{id}</code></p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
