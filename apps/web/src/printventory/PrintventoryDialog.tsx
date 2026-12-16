import { useEffect, useRef, useState } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IMPORT_BYTES, IMPORT_LIMIT, type ImportMatch } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  Field, Input, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { api, type StorageSourceDto } from "../lib/api.js";
import { mappedPaths, review, suggestRoot } from "./match.js";
import { MAX_BYTES, type Catalog } from "./reader.js";
import { WorkshopReview } from "./WorkshopReview.js";
import { SourceRecord } from "./SourceRecord.js";
import { CsvColumns } from "./CsvColumns.js";
import type { Mapping, Sample } from "./csv.js";

const PAGE = 50;
const formats: Record<Catalog["format"], string> = {
  backup: "Printventory backup", json: "Printventory JSON", printstash: "PrintStash v2",
  manyfold: "Manyfold data package", csv: "CSV catalog",
};
type Props = { orgId: string; sources: StorageSourceDto[]; initial: string | null; close: () => void };
export function PrintventoryDialog({ orgId, sources, initial, close }: Props) {
  const client = useQueryClient();
  const [library, setLibrary] = useState(initial ?? sources.find(s => !s.isManagedInbox)?.id ?? sources[0]?.id ?? "");
  const [fileVersion, setFileVersion] = useState(0);
  const [workshop, setWorkshop] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [csv, setCsv] = useState<{ sample: Sample; file: File; saved?: Mapping }>();
  const byHash = catalog?.format === "printstash";
  const relative = catalog?.format === "manyfold" || catalog?.format === "csv";
  const printventory = !csv && (!catalog || catalog.format === "backup" || catalog.format === "json");
  const [root, setRoot] = useState("");
  const [rows, setRows] = useState<ReturnType<typeof review>>();
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState("");
  const worker = useRef<Worker | null>(null);
  useEffect(() => () => { worker.current?.terminate(); worker.current = null; }, []);

  const batches = useQuery({ queryKey: ["printventory", orgId], queryFn: () => api.printventoryBatches(orgId) });
  function reset() {
    setError("");
    setMessage("");
    setRows(undefined);
    setSelected(new Set());
    setPage(0);
    setConfirm("");
  }
  function read(file: File, mapping?: Mapping) {
    reset();
    setCatalog(undefined);
    setWorkshop(false);
    if (!mapping) setCsv(undefined);
    else setCsv(value => value && { ...value, saved: mapping });
    setFileVersion(v => v + 1);
    if (file.size > MAX_BYTES) return setError("Choose a file up to 128 MiB.");
    worker.current?.terminate();
    const reader = new Worker(new URL("./reader.worker.ts", import.meta.url), { type: "module" });
    worker.current = reader;
    setReading(true);
    function finish(data?: Catalog | { sample: Sample }) {
      reader.terminate();
      clearTimeout(timer);
      if (worker.current !== reader) return;
      worker.current = null;
      setReading(false);
      if (!data) return setError("Cannot read this catalog. Check the format and choose up to 50,000 files. CSV rows must have the same number of columns.");
      if ("sample" in data) return setCsv({ file, sample: data.sample });
      if (!data.models.length && data.skippedRows) return setError("No valid file records. Check relative paths, sizes and SHA-256 values.");
      if (!data.models.length && !data.workshop.items.length && !data.workshop.warnings.length) return setError("This file contains no records.");
      if (!data.models.length) setWorkshop(true);
      setCatalog(data);
      setRoot(data.format === "json" || data.format === "backup" ? suggestRoot(data.models) : "");
    }
    const timer = setTimeout(() => finish(), 30000);
    reader.onerror = () => finish();
    reader.onmessage = event => finish(event.data);
    reader.postMessage({ file, mapping });
  }

  const action = useMutation({
    mutationFn: async (task: "preview" | "apply" | "undo") => {
      setError(""); setMessage("");
      if (task === "undo") {
        const { removed } = await api.undoPrintventory(confirm, orgId);
        return `Removed ${removed} imported records. Hub edits and files are unchanged.`;
      }
      if (!catalog) throw Error("Choose a catalog first.");
      if (task === "preview") {
        reset();
        const paths = mappedPaths(catalog.models, root);
        const matches: ImportMatch[] = [];
        if (byHash) {
          const hashes = [...new Set(catalog.models.map(m => m.record.sourceFile!.sha256!))];
          for (let i = 0; i < hashes.length; i += IMPORT_LIMIT) {
            matches.push(...await api.previewPrintventory({ library, hashes: hashes.slice(i, i + IMPORT_LIMIT) }, orgId));
          }
        } else {
          const valid = paths.filter(p => p !== undefined);
          for (let i = 0; i < valid.length; i += IMPORT_LIMIT) {
            matches.push(...await api.previewPrintventory({ library, paths: valid.slice(i, i + IMPORT_LIMIT) }, orgId));
          }
        }
        setRows(review(catalog.models, paths, matches));
        return;
      }
      const input = { library, format: catalog.format, rows: (rows ?? []).flatMap(({ match, model }) =>
        match && selected.has(match.id) ? [{ ...match, record: model.record }] : []) };
      if (new Blob([JSON.stringify(input)]).size > IMPORT_BYTES) throw Error("Select fewer records. A batch can contain up to 4 MiB.");
      const result = await api.applyPrintventory(input, orgId);
      return `Imported ${result.added} ${result.added === 1 ? "record" : "records"}. Skipped ${result.skipped}. Open a file to see its history.`;
    },
    onSuccess: result => {
      if (!result) return;
      reset();
      setMessage(result);
      for (const key of ["printventory", "files", "file-detail"]) void client.invalidateQueries({ queryKey: [key] });
    },
    onError: e => setError(e.message),
  });
  const savingWorkshop = useIsMutating({ mutationKey: ["printventory-workshop", orgId] }) > 0;
  const busy = reading || action.isPending || savingWorkshop;
  const ready = rows?.flatMap(row => row.match ? [row.match.id] : []) ?? [];
  return (
    <Dialog open onOpenChange={open => { if (!open && !action.isPending && !savingWorkshop) close(); }}>
      <DialogContent className="flex max-h-[90dvh] max-w-3xl flex-col overflow-hidden p-0">
        <DialogHeader>
          <DialogTitle>Import catalog</DialogTitle>
          <DialogDescription>Scan the files first. The catalog stays in this browser. Choose which records to share.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto p-5 text-sm">
          <p className="text-xs text-muted-foreground">Use a Printventory backup or JSON export, PrintStash v2 metadata JSON, Manyfold datapackage.json or a CSV file.</p>
          <Input aria-label="Catalog file" type="file" disabled={busy} onChange={e => {
            const file = e.target.files?.[0];
            if (file) read(file);
          }} />
          {reading && <p role="status">Reading catalog locally…</p>}
          {error && <p role="alert">{error}</p>}
          {csv && !catalog && <CsvColumns key={csv.file.name} sample={csv.sample} saved={csv.saved} busy={busy} apply={mapping => read(csv.file, mapping)} />}
          {printventory && <div className="flex flex-wrap gap-2">
            <Button size="sm" aria-pressed={!workshop} disabled={busy} variant={workshop ? "outline" : "secondary"}
              onClick={() => setWorkshop(false)}>Model files</Button>
            <Button size="sm" aria-pressed={workshop} disabled={busy} variant={workshop ? "secondary" : "outline"}
              onClick={() => setWorkshop(true)}>Workshop records</Button>
          </div>}
          {workshop && !reading && <WorkshopReview key={fileVersion} orgId={orgId} preview={catalog?.workshop} format={catalog?.format} />}
          {!workshop && catalog && <>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium">{formats[catalog.format]} · {catalog.models.length} {catalog.models.length === 1 ? "file" : "files"}</h3>
              {csv && <Button variant="outline" size="sm" disabled={busy} onClick={() => { reset(); setCatalog(undefined); }}>Change columns</Button>}
            </div>
            {!!catalog.skippedRows && <p role="status">Skipped {catalog.skippedRows} invalid records. Check paths, sizes and metadata.</p>}
            {!!catalog.skippedFields?.length && <details className="rounded-lg border border-border p-3 text-xs">
              <summary className="cursor-pointer">Fields Hub skips · {catalog.skippedFields.length}</summary>
              <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">{catalog.skippedFields.join(" · ")}</p>
            </details>}
            {catalog.format === "json" && <p className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs">
              JSON does not identify removed models. It omits collection membership, IDs and hashes. Review each path before you select it.
            </p>}
            <div className="grid gap-3 sm:grid-cols-2">
              {!byHash && <Field label={relative ? "Folder inside the library (optional)" : "Original folder in Printventory"}>
                <Input aria-label={relative ? "Folder inside the library" : "Original folder in Printventory"}
                  placeholder={relative ? "Leave blank for the library root" : undefined}
                  value={root} disabled={busy} onChange={e => { reset(); setRoot(e.target.value); }} />
              </Field>}
              <Field label="Scanned Hub library">
                <Select value={library} disabled={busy} onValueChange={v => { reset(); setLibrary(v); }}>
                  <SelectTrigger aria-label="Scanned Hub library"><SelectValue placeholder="Select a library" /></SelectTrigger>
                  <SelectContent><SelectGroup>{sources.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectGroup></SelectContent>
                </Select>
              </Field>
            </div>
            <p className="text-xs text-muted-foreground">{byHash
              ? "Preview sends SHA-256 hashes to Hub. Only unique matches with the same size qualify."
              : "Preview sends relative paths to Hub. Hub also checks sizes and hashes when available. Review path-only matches carefully."}</p>
            <Button size="sm" variant="outline" disabled={busy || !library || (printventory && !root)} onClick={() => action.mutate("preview")}>Preview matches</Button>
          </>}
          {!workshop && rows && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{ready.length} available · {rows.length - ready.length} skipped · {selected.size} selected</p>
              {catalog?.format === "backup" && <Button size="sm" variant="outline" disabled={busy}
                onClick={() => setSelected(new Set(selected.size ? [] : ready.slice(0, IMPORT_LIMIT)))}>
                {selected.size ? "Clear selection" : ready.length > IMPORT_LIMIT ? "Select first 500" : "Select matches"}
              </Button>}
            </div>
            {ready.length > IMPORT_LIMIT && <p className="text-xs text-muted-foreground">
              Select up to {IMPORT_LIMIT} files at a time. Preview again after each import to see the remaining files.
            </p>}
            <div className="divide-y divide-border rounded-lg border border-border">
              {rows.slice(page, page + PAGE).map(({ model, reason, match }, i) => (
                <div key={page+i} className="space-y-1 px-3 py-2 text-xs [overflow-wrap:anywhere]">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="accent-primary" checked={!!match && selected.has(match.id)}
                      disabled={busy || !match || (!selected.has(match.id) && selected.size >= IMPORT_LIMIT)}
                      onChange={e => {
                        if (!match) return;
                        const next = new Set(selected);
                        if (e.target.checked) next.add(match.id); else next.delete(match.id);
                        setSelected(next);
                      }} />
                    <span className="min-w-0 flex-1 font-mono">{model.filePath}
                      {match && (match.path !== model.filePath || match.member) && <span className="block text-muted-foreground">
                        Hub · {match.path}{match.member && " :: " + match.member}
                      </span>}
                    </span>
                    <span className={reason ? "text-muted-foreground" : "text-primary"}>
                      {reason ?? (model.record.sourceFile?.sha256 ? "SHA-256" : model.size == null ? "Path only" : "Path and size")}
                    </span>
                  </label>
                  {match && <details className="pl-5">
                    <summary className="cursor-pointer text-muted-foreground">View details · Tags {model.record.tags.length} · Attempts {model.record.printEvents.length}</summary>
                    <SourceRecord record={model.record} />
                  </details>}
                </div>
              ))}
            </div>
            {rows.length > PAGE && <div className="flex items-center justify-between">
              <Button size="sm" disabled={!page} onClick={() => setPage(page - PAGE)}>Previous</Button>
              {page + 1}–{Math.min(page + PAGE, rows.length)} of {rows.length}
              <Button size="sm" disabled={page + PAGE >= rows.length} onClick={() => setPage(page + PAGE)}>Next</Button>
            </div>}
            <Button disabled={busy || !selected.size} onClick={() => action.mutate("apply")}>Import selected ({selected.size})</Button>
          </>}
          {!workshop && message && <p role="status" className="text-primary">{message}</p>}
          {!workshop && batches.isError && <p role="alert">Cannot load previous imports.</p>}
          {!workshop && !!batches.data?.length && <section className="space-y-2 border-t border-border pt-3">
            <h3 className="font-semibold">Previous imports</h3>
            <p className="text-xs text-muted-foreground">Undo removes only the imported records in that batch.</p>
            {batches.data.map(b => <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>{b.library} · {formats[b.format as Catalog["format"]] ?? b.format} · {b.count} {b.count === 1 ? "record" : "records"} · {new Date(b.date).toLocaleString()}</span>
              {confirm === b.id && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("")}>Cancel</Button>}
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => confirm === b.id ? action.mutate("undo") : setConfirm(b.id)}>
                {confirm === b.id ? "Confirm undo" : "Undo"}
              </Button>
            </div>)}
          </section>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
