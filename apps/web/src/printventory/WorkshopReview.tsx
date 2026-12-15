import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { IMPORT_BYTES, type WorkshopRecord, type WorkshopSelection } from "@enmesh/shared";
import { api } from "../lib/api.js";
import type { WorkshopPreview } from "./workshop-reader.js";

const labels = { search: "Smart collection", part: "Stock", spool: "Spool", service: "Service", reminder: "Reminder" };
function describe(row: WorkshopRecord) {
  switch (row.kind) {
    case "search": return `Hub query · ${row.query}`;
    case "spool": return [row.vendor, row.material, row.color, row.remainingGrams == null ? "Weight unknown" : `${row.remainingGrams} g left`,
      row.pricePerKg == null ? "Price unknown" : `${row.pricePerKg} per kg`, row.lowStockGrams != null && `Low at ${row.lowStockGrams} g`,
      row.spoolmanId != null && `Source Spoolman #${row.spoolmanId}`].filter(Boolean).join(" · ");
    case "part": return [`${row.quantity} ${row.unit || "on hand"}`, row.category, row.lowStock != null && `Low at ${row.lowStock}`, row.notes].filter(Boolean).join(" · ");
    case "service": return [row.printer, row.date, row.type, row.description].filter(Boolean).join(" · ");
    case "reminder": return [row.printer, `Due ${row.date}`, row.status, row.type, row.intervalDays && `Every ${row.intervalDays} days`,
      row.lastCompleted && `Last done ${row.lastCompleted}`, row.description].filter(Boolean).join(" · ");
  }
}

function Summary({ record }: { record: WorkshopRecord }) {
  return <span className="block min-w-0 [overflow-wrap:anywhere]">
    <span className="mr-2 text-primary">{labels[record.kind]}</span>{record.name}
    <span className="mt-1 block text-muted-foreground">{describe(record)}</span>
  </span>;
}

export function WorkshopReview({ orgId, preview, format }: {
  orgId: string; preview?: WorkshopPreview; format?: string;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["printventory-workshop", orgId], queryFn: () => api.workshopDirectory(orgId) });
  const [selection, select] = useState(new Map<number, WorkshopSelection>());
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(0);
  const [historyPage, setHistoryPage] = useState(0);
  const action = useMutation({
    mutationKey: ["printventory-workshop", orgId],
    mutationFn: async (id: string | null) => {
      if (id) {
        await api.undoWorkshop(orgId, id);
        return "Removed the imported record. Existing equipment and stock are unchanged.";
      }
      const rows = [...selection.values()];
      if (new Blob([JSON.stringify(rows)]).size > IMPORT_BYTES) throw Error("Select fewer records. A batch can contain up to 4 MiB.");
      const { added, skipped } = await api.importWorkshop(orgId, rows);
      return `Saved ${added} records. Skipped ${skipped} due to duplicates or name conflicts.`;
    },
    onSuccess: async message => {
      setNotice(message);
      setConfirm("");
      select(new Map());
      setHistoryPage(0);
      await Promise.all(["printventory-workshop", "collections", "files"].map(key =>
        client.invalidateQueries({ queryKey: [key] })));
    },
  });
  if (query.isError) return <p role="alert">Cannot load workshop records. You need catalog and workshop access.</p>;
  if (!query.data) return <p role="status">Loading workshop…</p>;
  const { targets, entries, collections } = query.data;
  const busy = action.isPending;
  const pageSize = 40;
  const names = new Set(collections.map(c => c.toLowerCase()));
  const pager = (length: number, offset: number, jump: (n: number) => void) => length > pageSize &&
    <div className="flex items-center justify-between">
      <Button size="sm" variant="outline" disabled={!offset} onClick={() => jump(offset - pageSize)}>Previous</Button>
      {offset + 1}–{Math.min(offset + pageSize, length)} of {length}
      <Button size="sm" variant="outline" disabled={offset + pageSize >= length} onClick={() => jump(offset + pageSize)}>Next</Button>
    </div>;
  return <div className="space-y-3 text-xs">
    <p>Saved searches become smart collections across this workspace. Review each Hub query before you save it.</p>
    <p>Stock, prices and service records stay as read-only snapshots. Linking a record never changes a balance, connects to a device or schedules a reminder.</p>
    {format === "json" && <p className="text-amber-400">JSON omits saved searches and spool balances. Use a database backup for these records.</p>}
    {preview && <>
      {!!preview.warnings.length && <details className="rounded-lg border border-amber-500/40 p-3 [overflow-wrap:anywhere]">
        <summary className="cursor-pointer text-amber-400">Skipped records · {preview.warnings.length}</summary>
        {preview.warnings.map((warning, i) => <p key={i} className="mt-2">{warning}</p>)}
      </details>}
      <p className="font-semibold">Workshop preview · {preview.items.length} records</p>
      {preview.items.length > 100 && <p>Select up to 100 records per import.</p>}
      <div className="divide-y divide-border">
        {preview.items.slice(page, page + pageSize).map((record, index) => {
          const i = index + page;
          const selected = selection.get(i);
          const conflict = record.kind === "search" && names.has(record.name.toLowerCase());
          const kind = record.kind === "spool" ? "spool" : record.kind === "service" || record.kind === "reminder" ? "printer" : null;
          const options = kind && selected ? targets.filter(t => t.kind === kind && !t.missing) : [];
          return <div key={i} className="space-y-2 py-3">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="accent-primary" checked={!!selected} aria-label={`Import ${record.name}`}
                disabled={busy || conflict || (!selected && selection.size >= 100)} onChange={e => {
                  const next = new Map(selection);
                  if (e.target.checked) next.set(i, { record, link: null });
                  else next.delete(i);
                  setNotice("");
                  select(next);
                }} />
              <Summary record={record} />
            </label>
            {conflict && <p className="text-amber-400">A collection already uses this name.</p>}
            {!!options.length && selected && <Select disabled={busy} value={selected.link ?? "none"}
              onValueChange={v => select(new Map(selection).set(i, { record, link: v === "none" ? null : v }))}>
              <SelectTrigger aria-label={`Link ${record.name}`}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>
                <SelectItem value="none">Keep separate</SelectItem>
                {options.map(t => <SelectItem value={t.id} key={t.id}>{t.label}</SelectItem>)}
              </SelectGroup></SelectContent>
            </Select>}
          </div>;
        })}
      </div>
      {pager(preview.items.length, page, setPage)}
      {!!preview.items.length && <Button disabled={!selection.size || busy} onClick={() => action.mutate(null)}>Save workshop records ({selection.size})</Button>}
    </>}
    {notice && <p role="status" className="text-primary">{notice}</p>}
    {action.error && <p role="alert">{action.error.message}</p>}
    <section className="space-y-2 border-t border-border pt-3">
      <h3 className="font-semibold">Saved workshop records · {entries.length}</h3>
      {entries.slice(historyPage, historyPage + pageSize).map(row => <div key={row.id}
        className="space-y-2 rounded-lg border border-border p-3">
        <Summary record={row.record} />
        {row.link && <p>Linked to {targets.find(t => t.id === row.link)?.label ?? "unavailable equipment"}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-muted-foreground">Saved {new Date(row.createdAt).toLocaleString()}</span>
          {confirm === row.id && <>
            {row.record.kind === "search" && <p>Undo also removes the unchanged smart collection.</p>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("")}>Cancel</Button>
          </>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() =>
            confirm === row.id ? action.mutate(row.id) : setConfirm(row.id)}>
            {confirm === row.id ? "Confirm undo" : "Undo"}
          </Button>
        </div>
      </div>)}
      {pager(entries.length, historyPage, setHistoryPage)}
    </section>
  </div>;
}
