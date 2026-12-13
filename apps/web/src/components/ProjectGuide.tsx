import { useQuery } from "@tanstack/react-query";
import { currentSources, type Evidence, type GuideData } from "@enmesh/shared";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@enmesh/ui";
import { api } from "../lib/api.js";

export function Citation({ entry }: { entry: Evidence }) {
  const { item, capturedAt, url, section } = entry;
  return (
    <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
      <a className="text-primary underline" href={item.url ?? url} target="_blank" rel="noreferrer">
        {section === "replies" ? item.url ? "Designer reply" : "Designer reply (thread)" :
          section === "files" ? "Source listing" : "Designer description"}
      </a>
      {item.date && <span>{item.date}</span>}
      <span>Saved {new Date(capturedAt).toLocaleDateString()}</span>
    </div>
  );
}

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

const labels = { description: "Description", files: "Listed on site", replies: "Designer replies" };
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

export function ProjectGuide({ orgId, id, name, onClose }: {
  orgId: string; id: string; name: string; onClose: () => void;
}) {
  const query = useQuery({ queryKey: ["guide", orgId, id], queryFn: () => api.guide(id), refetchOnMount: "always" });
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col gap-4 overflow-hidden p-4 sm:max-w-3xl sm:p-6">
        <div className="min-w-0 shrink-0 pr-6">
          <DialogTitle className="truncate">{name}</DialogTitle>
          <DialogDescription>Build guide</DialogDescription>
        </div>
        <div className="grid min-h-0 min-w-0 gap-5 overflow-y-auto px-1 pb-1 [overflow-wrap:anywhere]">
          {query.isLoading && <p role="status">Loading sources…</p>}
          {query.error && <p role="alert">{query.error.message}</p>}
          {query.data && <SourceLibrary data={query.data} />}
          <p className="text-xs text-muted-foreground">Model Set ID for Capture · <code className="select-all">{id}</code></p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
