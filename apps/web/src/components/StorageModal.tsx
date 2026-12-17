import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { StorageSourceKind } from "@enmesh/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import { Cloud, FolderLock, HardDrive, RefreshCw } from "lucide-react";
import { api, type JobDto, type StorageSourceDto } from "../lib/api.js";

interface Props {
  open: boolean;
  sources: StorageSourceDto[];
  jobs: JobDto[];
  onClose: () => void;
  onRelink?: () => void;
  onImport?: () => void;
  onOpenFullSettings: () => void;
}

export function StorageModal({ open, sources, jobs, onClose, onImport, onRelink, onOpenFullSettings }: Props) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<StorageSourceKind>("local_ro");
  const [rootPath, setRootPath] = useState("/library");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3Endpoint, setS3Endpoint] = useState("");
  const [s3Prefix, setS3Prefix] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: () =>
      api.createStorageSource({
        name,
        kind,
        isManagedInbox: false,
        rootPath: kind !== "s3" ? rootPath : undefined,
        s3Bucket: kind === "s3" ? s3Bucket : undefined,
        s3Endpoint: kind === "s3" ? s3Endpoint : undefined,
        s3Prefix: kind === "s3" ? s3Prefix : undefined,
      }),
    onSuccess: () => {
      setName("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["storage-sources"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: (err) => setError((err as Error).message),
  });

  const scanMutation = useMutation({
    mutationFn: (id: string) => api.triggerScan(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-w-2xl max-h-[86vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader>
          <DialogTitle>Libraries &amp; Worker Queue</DialogTitle>
          <DialogDescription>
            Strictly read-only NAS volumes paired with your writable Managed Inbox or S3-compatible bucket.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-foreground">
                Configured Libraries ({sources.length})
              </h3>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenFullSettings();
                }}
              >
                Scanner Settings
              </Button>
            </div>

            {sources.map((src) => (
              <div
                key={src.id}
                className="rounded-lg border border-border bg-background/60 p-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex items-center gap-3">
                  {src.kind === "s3" ? (
                    <Cloud className="size-4 text-sky-400 shrink-0" aria-hidden="true" />
                  ) : src.kind === "local_ro" ? (
                    <FolderLock className="size-4 text-emerald-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <HardDrive className="size-4 text-primary shrink-0" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground truncate">
                        {src.name}
                      </span>
                      <Badge tone={src.kind === "local_ro" ? "success" : "accent"}>
                        {src.kind === "local_ro"
                          ? "Read-Only"
                          : src.isManagedInbox
                            ? "Managed Inbox"
                            : src.kind.toUpperCase()}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate font-mono tabular-nums mt-0.5">
                      {src.configJson.nasSync === true ? "NAS sync" : String(src.configJson.rootPath ?? src.configJson.s3Bucket ?? "")} ({src.fileCount}{" "}
                      entries)
                    </p>
                  </div>
                </div>
                {src.configJson.nasSync !== true && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => scanMutation.mutate(src.id)}
                    disabled={scanMutation.isPending}
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    Scan
                  </Button>
                )}
              </div>
            ))}
          </div>

          {onRelink && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
            <div className="text-xs"><h3 className="font-semibold">Moved a library?</h3>
              <p className="mt-1 text-muted-foreground">Keep your build progress, notes and slice links.</p>
            </div>
            <Button size="sm" variant="outline" onClick={onRelink}>Relink files</Button>
          </div>}

          {onImport && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
            <div className="text-xs"><h3 className="font-semibold">Bring your catalog into Hub</h3>
              <p className="mt-1 text-muted-foreground">Match Printventory, PrintStash, Manyfold or CSV records to scanned files.</p>
            </div>
            <Button size="sm" variant="outline" onClick={onImport}>Import catalog</Button>
          </div>}

          <form
            onSubmit={handleSubmit}
            className="rounded-xl border border-border bg-background/50 p-4 flex flex-col gap-3.5"
          >
            <h3 className="text-xs font-semibold text-foreground">Attach Storage Source</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Library name">
                <Input
                  required
                  placeholder="Synology 3D Models…"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field label="Storage adapter">
                <Select value={kind} onValueChange={(v) => setKind(v as StorageSourceKind)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="local_ro">Local / NAS Volume (Read-Only)</SelectItem>
                      <SelectItem value="local_rw">Local Writable Folder</SelectItem>
                      <SelectItem value="s3">S3-compatible bucket</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            {kind === "s3" ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <Input
                  required
                  spellCheck={false}
                  placeholder="Bucket name…"
                  value={s3Bucket}
                  onChange={(e) => setS3Bucket(e.target.value)}
                />
                <Input
                  spellCheck={false}
                  placeholder="Endpoint URL…"
                  value={s3Endpoint}
                  onChange={(e) => setS3Endpoint(e.target.value)}
                />
                <Input
                  spellCheck={false}
                  placeholder="Prefix…"
                  value={s3Prefix}
                  onChange={(e) => setS3Prefix(e.target.value)}
                />
              </div>
            ) : (
              <Input
                required
                spellCheck={false}
                placeholder="/library/models…"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
              />
            )}

            {error && <p className="text-xs text-destructive">{error}</p>}

            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Attaching…" : "Attach & Start Scan"}
              </Button>
            </div>
          </form>

          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold text-foreground">
              Recent jobs
            </h3>
            <div className="rounded-lg border border-border divide-y divide-border max-h-44 overflow-y-auto">
              {jobs.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">No background jobs yet.</p>
              ) : (
                jobs.slice(0, 12).map((job) => (
                  <div
                    key={job.id}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono text-foreground">{job.jobType}</span>
                      <span className="text-muted-foreground ml-2">
                        {job.progressMessage ?? job.lane}
                      </span>
                    </div>
                    <Badge
                      tone={
                        job.status === "completed"
                          ? "success"
                          : job.status === "failed"
                            ? "danger"
                            : "accent"
                      }
                    >
                      {job.status} {job.status === "running" ? `${job.progress}%` : ""}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
