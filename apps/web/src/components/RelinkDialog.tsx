import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelinkChoice, RelinkMapping, RelinkPage } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  Field, Input, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { api, type StorageSourceDto } from "../lib/api.js";

type Props = { orgId: string; sources: StorageSourceDto[]; initial: string | null; close: () => void };
const folder = (value: string) => value.trim().replaceAll("\\", "/").replace(/\/+$/, "");

export function RelinkDialog({ orgId, sources, initial, close }: Props) {
  const client = useQueryClient();
  const libraries = sources.filter(s => s.kind === "local_ro" && !s.configJson.nasSync);
  const first = libraries.find(s => s.id === initial) ?? libraries[0];
  const [mapping, setMapping] = useState<RelinkMapping>({ from: first?.id ?? "",
    to: libraries.find(s => s.id !== first?.id)?.id ?? "", oldFolder: "", newFolder: "" });
  const [page, setPage] = useState<RelinkPage>();
  const [choices, setChoices] = useState(new Map<string, RelinkChoice>());
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState("");
  const history = useQuery({ queryKey: ["relinks", orgId], queryFn: () => api.relinkHistory(orgId) });
  const name = (id: string) => libraries.find(s => s.id === id)?.name ?? "Unavailable library";
  const normalized = { ...mapping, oldFolder: folder(mapping.oldFolder), newFolder: folder(mapping.newFolder) };
  const action = useMutation({
    mutationFn: async (task: "preview" | "next" | "apply" | "undo") => {
      setNotice("");
      if (task === "preview" || task === "next") {
        setPage(undefined);
        const result = await api.previewRelink(orgId, { ...normalized, after: task === "next" ? page?.next : undefined });
        setPage(result);
        setChoices(new Map());
        return;
      }
      if (task === "apply") {
        const { linked } = await api.applyRelink(orgId, normalized, [...choices.values()]);
        setNotice(`Relinked ${linked} file${linked === 1 ? "" : "s"}. Preview again to review the rest.`);
      } else {
        await api.undoRelink(orgId, confirm);
        setNotice("Restored the original catalog path. Files on disk did not change.");
      }
      setConfirm("");
      setChoices(new Map());
      setPage(undefined);
      await Promise.all(["relinks", "files", "storage-sources", "model-sets", "printventory", "guide"].map(key =>
        client.invalidateQueries({ queryKey: [key] })));
    },
  });
  const busy = action.isPending;
  function update(changes: Partial<RelinkMapping>) {
    setMapping({ ...mapping, ...changes });
    setPage(undefined);
    setChoices(new Map());
    setNotice("");
    action.reset();
  }
  const selected = new Set([...choices.values()].map(c => c.target));
  const counts = new Map<string, number>();
  for (const row of page?.rows ?? []) for (const choice of row.choices) {
    counts.set(choice.target, (counts.get(choice.target) ?? 0) + 1);
  }
  const unique = page?.rows.flatMap(row => row.choices.length === 1 && !row.changed && !row.unavailable && !row.inUse &&
    counts.get(row.choices[0]!.target) === 1 ? row.choices : []) ?? [];
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="flex max-h-[90dvh] max-w-3xl flex-col overflow-hidden p-0">
      <DialogHeader>
        <DialogTitle>Relink files</DialogTitle>
        <DialogDescription>Keep build history when files move between read-only libraries. Hub changes only the catalog.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto p-5 text-sm [overflow-wrap:anywhere]">
        {libraries.length < 2 ? <p>Attach the new folder as a second read-only library and wait for the scan to finish.</p> : <>
          <p className="text-xs text-muted-foreground">Scan the destination first. Enter folders relative to each library or leave them blank for the whole library.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["from", "to"] as const).map(key => {
              const label = key === "from" ? "Original library" : "Destination library";
              const sub = key === "from" ? "oldFolder" : "newFolder";
              const title = key === "from" ? "Original folder" : "Destination folder";
              return <div className="min-w-0 space-y-3" key={key}>
                <Field label={label}>
                  <Select value={mapping[key]} disabled={busy} onValueChange={v => update({ [key]: v })}>
                    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
                    <SelectContent><SelectGroup>{libraries.map(lib =>
                      <SelectItem key={lib.id} value={lib.id}>{lib.name}</SelectItem>)}</SelectGroup></SelectContent>
                  </Select>
                </Field>
                <Field label={title}><Input aria-label={title} value={mapping[sub]} placeholder="All folders"
                  disabled={busy} onChange={e => update({ [sub]: e.target.value })} /></Field>
              </div>;
            })}
          </div>
          <Button size="sm" variant="outline" disabled={busy || mapping.from === mapping.to} onClick={() => action.mutate("preview")}>Preview matches</Button>
          {mapping.from === mapping.to && <p>Choose two different libraries.</p>}
        </>}
        {busy && <p role="status">Working on your library…</p>}
        {notice && <p role="status" className="text-primary">{notice}</p>}
        {action.error && <p role="alert">{action.error.message}</p>}
        {page && <>
          {page.sourceOffline && <p className="text-amber-400">The original folder is empty or unavailable. Hub compares the last scan with the destination files.</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Review files · {page.rows.length}</h3>
            {!!unique.length && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => setChoices(new Map([...choices, ...unique.map(c => [c.id, c] as const)]))}>Select unique matches ({unique.length})</Button>}
          </div>
          <p className="text-xs text-muted-foreground">Hub hides the destination entry until you undo the link. It keeps both records separate. Only identical contents can carry over a slice.</p>
          {!page.rows.length && <p>No original files in this folder.</p>}
          <div className="divide-y divide-border text-xs">
            {page.rows.map(row => <fieldset key={row.id} disabled={busy} className="min-w-0 space-y-2 py-3">
              <legend className="pt-2 font-medium">{row.path}</legend>
              {row.changed && <p className="text-amber-400">The mapped file changed. Keep it separate or choose an identical copy.</p>}
              {row.inUse && <p className="text-amber-400">A matching copy already has records. Hub keeps it separate.</p>}
              {row.unavailable && <p className="text-amber-400">A file is unavailable or the scan is out of date. Scan the library again.</p>}
              {!row.choices.length && !row.unavailable && !row.inUse && !row.changed && <p>No identical copy in this folder.</p>}
              {row.choices.length > 1 && <p>Which copy do you want to use?</p>}
              {row.choices.map(choice => <label key={choice.target} className="flex items-start gap-2">
                <input type="radio" className="accent-primary" name={row.id} checked={choices.get(row.id)?.target === choice.target}
                  disabled={selected.has(choice.target) && choices.get(row.id)?.target !== choice.target}
                  onChange={() => setChoices(new Map(choices).set(row.id, choice))} />
                <span><span className="text-primary">Verified · </span>{choice.destination}</span>
              </label>)}
              {!!row.choices.length && <label className="flex items-center gap-2 text-muted-foreground">
                <input type="radio" className="accent-primary" name={row.id} checked={!choices.has(row.id)}
                  onChange={() => { const next = new Map(choices); next.delete(row.id); setChoices(next); }} />Keep separate
              </label>}
            </fieldset>)}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !choices.size} onClick={() => action.mutate("apply")}>Relink selected ({choices.size})</Button>
            {page.next && <Button variant="outline" disabled={busy || !!choices.size} onClick={() => action.mutate("next")}>Next files</Button>}
          </div>
        </>}
        <section className="space-y-2 border-t border-border pt-3 text-xs">
          <h3 className="font-semibold">Previous links</h3>
          {history.error && <p role="alert">{history.error.message}</p>}
          {history.data?.length === 0 && <p className="text-muted-foreground">No files relinked yet.</p>}
          {history.data?.map(link => <div key={link.id} className="space-y-2 rounded-lg border border-border p-3">
            <p>{name(link.originalLibrary)} / {link.originalPath}</p>
            <p className="text-primary">To {name(link.library)} / {link.path}</p>
            {confirm === link.id && <p>Restore the original path? The file stays unavailable until the original returns.</p>}
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() =>
                confirm === link.id ? action.mutate("undo") : setConfirm(link.id)}>{confirm === link.id ? "Confirm undo" : "Undo"}</Button>
              {confirm === link.id && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("")}>Cancel</Button>}
            </div>
          </div>)}
        </section>
      </div>
    </DialogContent>
  </Dialog>;
}
