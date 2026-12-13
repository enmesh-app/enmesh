import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isSliceSource } from "@enmesh/shared";
import {
  Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@enmesh/ui";
import { api, type FileEntryDto } from "../lib/api.js";

function useSetFiles(orgId: string, id: string) {
  return useQuery({
    queryKey: ["set-files", orgId, id],
    queryFn: () => api.getModelSet(id),
    enabled: !!id,
    refetchOnMount: "always",
  });
}

export function SliceHistory({ orgId, target, onClose, onOpen }: {
  orgId: string;
  target: { id: string; name: string };
  onClose: () => void;
  onOpen: (file: FileEntryDto) => void;
}) {
  const { data, error, isLoading } = useSetFiles(orgId, target.id);
  const files = new Map(data?.files.map((file) => [file.id, file]));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] min-w-0 overflow-y-auto">
        <DialogTitle>Slice history</DialogTitle>
        <DialogDescription>{target.name}</DialogDescription>
        {isLoading && <p role="status">Loading revisions…</p>}
        {error && <p role="alert">{error.message}</p>}
        {data?.gcodeRevisions.length === 0 && <p className="text-sm">Open a G-code file to link a slice to this Model Set.</p>}
        {data?.gcodeRevisions.map((rev) => {
          const file = files.get(rev.fileEntryId);
          const source = files.get(rev.sourceFileEntryId);
          return (
            <div className="grid min-w-0 gap-1 border-t pt-3 text-sm" key={rev.version}>
              <p className="text-xs text-muted-foreground">Revision {rev.version} · {new Date(rev.createdAt).toLocaleString()}</p>
              <p className="break-all font-medium">{file?.filename ?? "Slice unavailable"}</p>
              <p className="break-all text-xs text-muted-foreground">
                Source · {source?.filename ?? "Unavailable"} · <code title={rev.sourceSha256}>{rev.sourceSha256.slice(0, 12)}</code>
                {source && source.sha256 !== rev.sourceSha256 && " (source changed)"}
              </p>
              {file && file.sha256 === rev.sha256
                ? <Button className="mt-2 justify-self-start" size="sm" variant="outline" onClick={() => onOpen(file)}>Open slice</Button>
                : <p className="text-xs">This version is no longer available.</p>}
            </div>
          );
        })}
      </DialogContent>
    </Dialog>
  );
}

export function SliceLink({ file }: { file: FileEntryDto }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [id, setId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const sets = useQuery({
    queryKey: ["slice-sets", file.orgId, search],
    queryFn: () => api.listModelSets({ q: search }),
    enabled: open,
  });
  const detail = useSetFiles(file.orgId, id);
  const sources = detail.data?.files.filter((row) => isSliceSource(row) && row.sha256);
  const source = sources?.find((row) => row.id === sourceId);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.linkGcode(id, {
      fileEntryId: file.id, sha256: file.sha256!,
      sourceFileEntryId: sourceId, sourceSha256: source!.sha256!,
    }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["model-sets", file.orgId] });
      void client.invalidateQueries({ queryKey: ["set-files", file.orgId, id] });
      void client.invalidateQueries({ queryKey: ["pack-roles", file.orgId, id] });
    },
  });
  const error = sets.error ?? detail.error ?? save.error;
  return (
    <details className="shrink-0 rounded-lg border p-3 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Link to a Model Set</summary>
      <div className="mt-3 grid min-w-0 gap-2">
        <Input aria-label="Search Model Sets" placeholder="Search Model Sets" value={search} disabled={save.isPending}
          onChange={(event) => { setSearch(event.target.value); setId(""); setSourceId(""); save.reset(); }} />
        <Select value={id} disabled={save.isPending} onValueChange={(value) => { setId(value); setSourceId(""); save.reset(); }}>
          <SelectTrigger aria-label="Model Set"><SelectValue placeholder="Choose a Model Set" /></SelectTrigger>
          <SelectContent>{sets.data?.items.map((set) => <SelectItem key={set.id} value={set.id}>{set.name}</SelectItem>)}</SelectContent>
        </Select>
        {sets.data?.items.length === 0 && <p>No matching Model Sets.</p>}
        {sources && (sources.length ? (
          <Select value={sourceId} disabled={save.isPending} onValueChange={(value) => { setSourceId(value); save.reset(); }}>
            <SelectTrigger aria-label="Source geometry"><SelectValue placeholder="Choose source geometry" /></SelectTrigger>
            <SelectContent>{sources.map((row) => (
              <SelectItem key={row.id} value={row.id}>{row.filename} · {row.sha256!.slice(0, 10)}</SelectItem>
            ))}</SelectContent>
          </Select>
        ) : <p>This Model Set has no indexed source geometry.</p>)}
        {error && <p role="alert">{error.message}</p>}
        {save.data && <p role="status">Linked as revision {save.data.version}.</p>}
        <Button size="sm" disabled={!source || save.isPending || save.isSuccess} onClick={() => save.mutate()}>Save revision</Button>
      </div>
    </details>
  );
}
