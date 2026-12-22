import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SLICER_PROTOCOLS, type PreparedProject, type ProjectSlicer } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { ArrowRight, Download, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { api } from "../lib/api.js";

import { ProjectComparison } from "./ProjectComparison.js";
import { ProjectPresets } from "./ProjectPresets.js";

export const label = (id: string) => SLICER_PROTOCOLS.find(item => item.id === id)?.name ?? "Unknown source";

export function Report({ project, refresh, busy }: { busy?: boolean; project: PreparedProject; refresh: () => void }) {
  const { report, target, expiresAt, sizeBytes } = project;
  const [expired, setExpired] = useState(false);
  const [opened, setOpened] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const counts = [
    ["Objects", report.objects], ["Copies", report.instances], ["Plates", report.plates],
    ["Assigned slots", report.filamentSlots],
  ] as const;
  return <>
    <div className="min-h-0 space-y-3 overflow-y-auto p-5 text-sm">
      <div className="flex flex-wrap items-center gap-2 font-medium">
        <span>{label(report.source)}</span><ArrowRight className="size-4 text-muted-foreground" />
        <span className="text-primary">{label(target)}</span>
      </div>
      {report.objects !== null && <dl className="grid grid-cols-2 gap-y-3 rounded-lg border border-border bg-background/60 py-3 sm:grid-cols-4">
        {counts.map(([name, count]) => <div key={name} className="px-3">
          <dt className="text-xs text-muted-foreground">{name}</dt>
          <dd className="font-mono text-lg tabular-nums">{count?.toLocaleString() ?? "Unknown"}</dd>
        </div>)}
      </dl>}
      {report.original ? <p>The project matches this slicer. Hub will open the original without changing it.</p> :
        <div className="space-y-1.5">
          <h3 className="font-semibold">In the copy</h3>
          <p>Hub keeps geometry, positions and supported colors. The original stays intact.</p>
          {report.paintedFaces !== null && report.paintedFaces > 0 && <p>Review the colors on {report.paintedFaces.toLocaleString()} painted triangles.</p>}
          <p className="text-muted-foreground">The copy excludes support paint, presets and toolpaths.</p>
        </div>}
      {report.layout && report.objects !== null && <>
        <ProjectComparison layout={report.layout} />
        <ProjectPresets layout={report.layout} />
      </>}
      {(report.warnings.length > 0 || report.source === "unknown") &&
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs leading-relaxed">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><TriangleAlert className="size-4 text-amber-500" />Review before slicing</h3>
          {report.source === "unknown" && <p>Hub could not identify a single source slicer. Compare the copy with the original.</p>}
          {report.warnings.map(message => <p key={message}>{message}</p>)}
        </div>}
      <p className="break-all font-mono text-xs text-muted-foreground">{project.filename} · {Math.ceil(sizeBytes / 1024)} KiB</p>
    </div>
    <div className="shrink-0 space-y-3 border-t border-border px-5 py-4">
      {expired ? <p role="status" className="text-sm">The links expired. Refresh to review the latest file.</p> :
        <div className="flex flex-wrap gap-2">
          {!opened && <a href={project.slicerUri} onClick={() => setOpened(true)}
            className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
            <ExternalLink className="size-4" />Open in {label(target)}
          </a>}
          {!downloaded && <a href={project.downloadPath} download={project.filename} onClick={() => setDownloaded(true)}
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium hover:bg-accent">
            <Download className="size-4" />Download {report.original ? "original" : "copy"}
          </a>}
        </div>}
      {(expired || downloaded || opened) && <div className="flex flex-wrap items-center justify-between gap-2">
        {opened && !expired && !downloaded && <p role="status" className="text-xs">If the app did not open, use Download.</p>}
        <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>Refresh links</Button>
      </div>}
    </div>
  </>;
}

export function ProjectHandoff({ id, filename, target, initialPlate, close }: {
  id: string; filename: string; target: ProjectSlicer; initialPlate?: number; close: () => void;
}) {
  // Never reuse a spent desktop link when the dialog reopens.
  const session = useId();
  const [plate, setPlate] = useState(initialPlate === undefined ? "all" : String(initialPlate));
  const query = useQuery({
    queryKey: ["prepare-3mf", id, target, session, plate],
    queryFn: () => plate === "all" ? api.prepareProject(id, target) : api.prepareProject(id, target, Number(plate)),
    retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  const refresh = () => void query.refetch();
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="flex max-h-[94dvh] flex-col overflow-y-auto sm:max-w-xl">
      <DialogHeader className="shrink-0">
        <DialogTitle>Prepare for {label(target)}</DialogTitle>
        <DialogDescription className="line-clamp-2 break-all">{filename}</DialogDescription>
      </DialogHeader>
      {!!query.data?.report.layout?.choices.length && <div className="shrink-0 px-5">
        <Select value={plate} onValueChange={setPlate}>
          <SelectTrigger aria-label="Plates to prepare"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All plates</SelectItem>
            {query.data.report.layout.choices.map(([id, name, count]) =>
              <SelectItem key={id} value={String(id)}>Plate {id} {name} ({count})</SelectItem>)}
          </SelectContent>
        </Select>
      </div>}
      {query.isFetching ? <p role="status" className="flex gap-2 p-5 text-sm">
        <LoaderCircle className="size-4 motion-safe:animate-spin" />Reading the project and preparing your file…
      </p> : query.error ? <div className="min-h-0 space-y-3 overflow-y-auto p-5 text-sm">
        <p role="alert">{query.error.message}</p>
        <div className="flex flex-wrap items-center gap-4">
          {plate !== "all" && <Button size="sm" onClick={() => setPlate("all")}>All plates</Button>}
          <Button size="sm" onClick={refresh}>Try again</Button>
          <a className="underline" href={api.fileDownloadUrl(id)} download={filename}>Download original</a>
        </div>
      </div> : query.data && <Report key={query.data.downloadPath} project={query.data} refresh={refresh} />}
    </DialogContent>
  </Dialog>;
}
