import { useEffect, useRef, useState } from "react";
import type { PreparedProject, ProjectSlicer } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { api } from "../lib/api.js";
import { Report, label } from "./ProjectHandoff.js";

type File = { id: string; filename: string };
type Result = { project: PreparedProject } | { error: string };

export function ProjectBatch({ files, close }: { files: File[]; close: () => void }) {
  const [target, setTarget] = useState<ProjectSlicer>();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [current, setCurrent] = useState<string>();
  const [busy, setBusy] = useState(false);
  const stopped = useRef(false);
  useEffect(() => { stopped.current = false; return () => { stopped.current = true; }; }, []);
  async function prepare(queue: File[]) {
    if (!target || busy || !queue.length || queue.length > 20) return;
    setBusy(true);
    for (const { id } of queue) {
      if (stopped.current) break;
      setCurrent(id);
      let result: Result;
      try { result = { project: await api.prepareProject(id, target) }; }
      catch (e) { result = { error: e instanceof Error ? e.message : "Preparation failed." }; }
      if (!stopped.current) setResults(old => ({ ...old, [id]: result }));
    }
    setCurrent(undefined);
    setBusy(false);
  }
  return <Dialog open onOpenChange={open => { if (!open) { stopped.current = true; close(); } }}>
    <DialogContent className="flex max-h-[94dvh] flex-col sm:max-w-xl">
      <DialogHeader className="shrink-0">
        <DialogTitle>Prepare selected 3MFs</DialogTitle>
        <DialogDescription>Review and download each file separately. Closing stops the batch after the current file.</DialogDescription>
      </DialogHeader>
      <div className="flex shrink-0 flex-wrap gap-2 px-4">
        <Select value={target ?? ""} disabled={busy} onValueChange={v => { setTarget(v as ProjectSlicer); setResults({}); }}>
          <SelectTrigger aria-label="Target slicer"><SelectValue placeholder="Choose slicer" /></SelectTrigger>
          <SelectContent>{["orcaslicer","bambustudio","prusaslicer"].map(id =>
            <SelectItem key={id} value={id}>{label(id)}</SelectItem>)}</SelectContent>
        </Select>
        <Button disabled={!target || busy || !files.length || files.length > 20} onClick={() => void prepare(files)}>Prepare {files.length} files</Button>
      </div>
      {!files.length || files.length > 20 ? <p className="p-4">Select 1 to 20 model 3MFs.</p> :
        <div className="min-h-0 space-y-2 overflow-auto p-4 text-sm">
          {files.map(file => {
            const result = results[file.id];
            return <section key={file.id} className="rounded-lg border border-border p-2">
              <p className="break-all font-medium">{file.filename}</p>
              {current === file.id ? <p role="status">Preparing…</p> : result && ("error" in result ?
                <><p role="alert">{result.error}</p><Button size="sm" disabled={busy} onClick={() => void prepare([file])}>Retry</Button></> :
                <details><summary className="cursor-pointer text-primary">Review file</summary>
                  <Report key={result.project.downloadPath} project={result.project} refresh={() => void prepare([file])} busy={busy} />
                </details>)}
            </section>;
          })}
        </div>}
    </DialogContent>
  </Dialog>;
}
