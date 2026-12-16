import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { compareStudioReview, type Build, type ProjectData, type StudioOffer } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from "@enmesh/ui";
import { api, ApiError, type OrgSummary } from "../../lib/api.js";
import { card, Choice, field } from "./fields.js";
import { Summary } from "./StudioReviews.js";
import { requestStudioOffer, studioOrigin } from "./studio-transfer.js";

type Destination = { id: string; name: string; buildId: string };
type Props = {
  requestId: string; studio?: string; org: OrgSummary; organizations: OrgSummary[];
  switchOrg: (id: string) => void; close: (target?: Destination) => void;
};

export function ReviewHandoff({ requestId, studio, org, organizations, switchOrg, close }: Props) {
  const origin = studioOrigin(studio);
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [projectId, setProjectId] = useState("");
  const [buildId, setBuildId] = useState("");
  const [partId, setPartId] = useState("");
  const [waiting, setWaiting] = useState<Build>();
  const [preview, setPreview] = useState<{ build: Build; offer: StudioOffer }>();
  const [error, setError] = useState("");
  const writable = organizations.filter(o => o.role !== "viewer");
  // Once Studio sends the review, the comparison is self-contained.
  const connected = !!(origin && (preview || (window.opener && window.opener !== window && !window.opener.closed)));
  const canSelect = connected && org.role !== "viewer";
  const projects = useQuery({
    queryKey: ["review-projects", org.id, search, offset], queryFn: () => api.listModelSets({ q: search, offset }),
    enabled: canSelect, refetchOnWindowFocus: false,
  });
  const guideKey = ["guide", org.id, projectId];
  const guide = useQuery({ queryKey: guideKey, queryFn: () => api.guide(projectId), enabled: canSelect && !!projectId,
    refetchOnWindowFocus: false, refetchOnMount: "always" });
  const project = projects.data?.items.find(row => row.id === projectId);
  const build = guide.data?.builds.find(row => row.id === buildId);
  const parts = build?.plan.requirements.filter(row => row.kind === "part") ?? [];
  const part = parts.find(row => row.id === partId);
  const comparison = preview && compareStudioReview(preview.build.plan, partId, preview.offer);
  const target = project && build && part && { id: project.id, name: project.name, buildId };
  const accept = useMutation({
    mutationFn: ({ build, offer }: { build: Build; offer: StudioOffer }) => api.acceptStudioReview(projectId, {
      orgId: org.id, buildId: build.id, revision: build.revision, partId, offer,
    }),
    onSuccess: saved => {
      client.setQueryData<ProjectData>(guideKey, old => old && ({ ...old, builds: old.builds.map(b => b.id === saved.id ? saved : b) }));
      void client.invalidateQueries({ queryKey: ["recent-builds", org.id] });
      close(target);
    },
  });
  useEffect(() => {
    if (!waiting || !origin) return;
    return requestStudioOffer(window.opener, origin, requestId, offer => {
      if (offer) setPreview({ build: waiting, offer });
      else setError("Could not get the review. Send it again from Studio or import the review file.");
      setWaiting(undefined);
    });
  }, [waiting, requestId, origin]);

  const locked = !!(waiting || preview);
  const rejected = accept.error instanceof ApiError && accept.error.status < 500;
  const unconfirmed = accept.isError && !rejected;
  const mismatch = preview && part && (part.name.toLowerCase() !== preview.offer.review.name.toLowerCase() ||
    (comparison?.previous && comparison.previous.project !== preview.offer.review.project));
  const file = guide.data?.files.find(f => f.id === part?.fileId);
  const changed = part?.fileId && (!file || !part.digest || part.digest !== file.sha256);
  return <Dialog open onOpenChange={open => { if (!open && !accept.isPending) close(); }}>
    <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col gap-4 overflow-hidden p-4 sm:max-w-2xl sm:p-6">
      <div className="shrink-0 pr-5">
        <DialogTitle>Review a slice from Studio</DialogTitle>
        <DialogDescription>Link a review to one part. This never approves or queues a print.</DialogDescription>
      </div>
      <div className="grid min-h-0 min-w-0 gap-3 overflow-y-auto px-1 text-sm [overflow-wrap:anywhere]">
        {!connected ? <p role="alert">{error || "Keep Studio open and connect both site addresses, or import the review file."}</p> :
          !writable.length ? <p role="alert">You need a workspace with write access.</p> :
          locked ? <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
            <p className="text-xs text-muted-foreground">{org.name} / {project?.name}</p>
            <h3 className="font-semibold">{build?.plan.name} · {part?.name}</h3>
          </div> : <>
            <Choice label="Workspace" value={canSelect ? org.id : ""} empty="Choose workspace"
              options={writable.map(o => [o.id, o.name])} onChange={id => { if (id) switchOrg(id); }} />
            {canSelect && <>
              <label className="grid gap-1 text-xs">Find a project
                <input className={field} type="search" value={search} onChange={e => {
                  setSearch(e.target.value); setOffset(0); setProjectId(""); setBuildId(""); setPartId("");
                }} />
              </label>
              <Choice label="Project" value={projectId} empty="Choose project" disabled={!projects.data}
                options={(projects.data?.items ?? []).map(p => [p.id, p.name])}
                onChange={id => { setProjectId(id); setBuildId(""); setPartId(""); }} />
              {(offset > 0 || projects.data?.items.length === 60) && <div className="flex gap-2">
                {[-60, 60].map(step => <Button key={step} size="sm" variant="outline"
                  disabled={step < 0 ? !offset : projects.data?.items.length !== 60}
                  onClick={() => { setOffset(offset + step); setProjectId(""); setBuildId(""); setPartId(""); }}>
                  {step < 0 ? "Previous projects" : "More projects"}
                </Button>)}
              </div>}
              {project && guide.data && (guide.data.builds.length ?
                <Choice label="Named build" value={buildId} empty="Choose build" options={guide.data.builds.map(b => [b.id, b.plan.name])}
                  onChange={id => { setBuildId(id); setPartId(""); }} /> : <p>Create a named build in this project first.</p>)}
              {build && (parts.length ?
                <Choice label="Part" value={partId} empty="Choose part" options={parts.map(r => [r.id, [r.name, r.variant, r.revision].filter(Boolean).join(" · ")])}
                  onChange={setPartId} /> : <p>Add a printed part to this build first.</p>)}
              <p className="text-xs text-muted-foreground">Select Compare review to get slice details from {origin}.
                The model and G-code stay in Studio. You decide whether to save.</p>
            </>}
          </>}
        {waiting && <p role="status">Verifying the saved slice in Studio…</p>}
        {preview && <>
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <div className={card + " content-start"}><h3 className="font-semibold">Current review</h3>
              {comparison?.previous ? <Summary review={comparison.previous} /> : <p>No review linked yet.</p>}</div>
            <div className={card + " content-start border-primary/40"}><h3 className="font-semibold">Incoming review</h3>
              <Summary review={preview.offer.review} origin={origin} /></div>
          </div>
          {preview.offer.manual && <p>External slice · Someone linked this file manually. Check the part, material and printer.</p>}
          {mismatch && <p role="alert">The name or source project differs. Check the destination before linking.</p>}
          {changed && <p role="alert">The part file changed or is unavailable. Check the saved revision before linking.</p>}
          {comparison?.duplicate && <p role="status">This review is already linked.</p>}
          {comparison?.error && <p role="alert">{comparison.error}</p>}
        </>}
        {connected && (error || accept.error || projects.error || guide.error) && <p role="alert" className="text-destructive">
          {unconfirmed ? "Hub could not confirm the save. Retry to check the result without adding a duplicate." :
            error || accept.error?.message || projects.error?.message || guide.error?.message}
        </p>}
      </div>
      <div className="flex shrink-0 justify-between gap-2 border-t border-border pt-3">
        <Button variant="outline" disabled={accept.isPending} onClick={() => close()}>
          {accept.isError ? "Close" : preview ? "Decline" : "Cancel"}
        </Button>
        {preview ? comparison?.duplicate ?
          <Button onClick={() => close(target)}>Open build</Button> :
          <Button disabled={!target || !comparison?.part || accept.isPending || rejected} onClick={() => accept.mutate(preview)}>
            {unconfirmed ? "Retry" : "Accept review"}
          </Button> :
          <Button disabled={!connected || !target || !!waiting || !!error || guide.isFetching} onClick={() => setWaiting(build)}>Compare review</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
