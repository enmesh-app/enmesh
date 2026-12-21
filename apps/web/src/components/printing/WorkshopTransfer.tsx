import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@enmesh/ui";
import type { WorkshopTransfer, WorkshopTransferPreview } from "@enmesh/shared";
import { apiFetch } from "../../lib/api.js";
import { WorkshopTransferSchema } from "@enmesh/shared";

type Template = {
  source: string;
  sourceId: string;
  name: string;
  workshop: WorkshopTransfer["profiles"][number]["workshop"];
  createdAt: string;
};
type SavedHistory = {
  source: string;
  sourceId: string;
  record: WorkshopTransfer["history"][number];
  createdAt: string;
};
const base = "/api/v1/workshop-transfer";

export function WorkshopTransfer({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [archive, setArchive] = useState<WorkshopTransfer | null>(null);
  const [name, setName] = useState("");
  const [review, setReview] = useState<(WorkshopTransferPreview & { previewId: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState<{ added: number; skipped: number; blocked: number } | null>(null);
  const [page, setPage] = useState(0);
  const epoch = useRef(0);
  const templates = useQuery({
    queryKey: ["workshop-templates", orgId],
    enabled: canManage,
    queryFn: () => apiFetch<{ items: Template[] }>(base + "/templates"),
  });
  const history = useQuery({
    queryKey: ["workshop-history-imports", orgId],
    enabled: canManage,
    queryFn: () => apiFetch<{ items: SavedHistory[] }>(base + "/history"),
  });

  async function choose(file: File | undefined) {
    const stamp = ++epoch.current;
    setReview(null);
    setArchive(null);
    setApplied(null);
    setError("");
    if (!file) return;
    if (file.size > 9_000_000) {
      setError("Choose a JSON export under 9 MB.");
      return;
    }
    try {
      const data: unknown = JSON.parse(await file.text());
      if (stamp !== epoch.current) return;
      if (!data || typeof data !== "object" || (data as { format?: string }).format !== "enmesh-workshop") {
        throw new Error("Choose an Enmesh workshop export.");
      }
      const parsed = WorkshopTransferSchema.safeParse(data);
      if (!parsed.success) {
        const unsupported = parsed.error.issues.flatMap((issue) =>
          issue.code === "unrecognized_keys" ? issue.keys : [],
        );
        setError(
          unsupported.length
            ? "Unsupported fields: " + [...new Set(unsupported)].join(", ")
            : "This export has missing or invalid fields. Check that it is a complete Enmesh workshop export.",
        );
        return;
      }
      setArchive(parsed.data);
      setName(file.name);
    } catch (cause) {
      if (stamp === epoch.current) setError(cause instanceof Error ? cause.message : "Could not read this export.");
    }
  }
  async function preview() {
    if (!archive) return;
    const stamp = epoch.current;
    setReview(null);
    setApplied(null);
    setBusy(true);
    setError("");
    try {
      const value = await apiFetch<WorkshopTransferPreview & { previewId: string }>(base + "/preview", {
        method: "POST",
        body: JSON.stringify({ archive }),
      });
      if (stamp === epoch.current) setReview(value);
    } catch (cause) {
      if (stamp === epoch.current) setError(cause instanceof Error ? cause.message : "Could not preview this import.");
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!archive || !review) return;
    const stamp = epoch.current;
    setBusy(true);
    setError("");
    try {
      const result = await apiFetch<{ added: number; skipped: number; blocked: number }>(base + "/apply", {
        method: "POST",
        body: JSON.stringify({ archive, previewId: review.previewId }),
      });
      if (stamp === epoch.current) {
        setApplied(result);
        await Promise.all([templates.refetch(), history.refetch()]);
      }
    } catch (cause) {
      if (stamp === epoch.current) setError(cause instanceof Error ? cause.message : "Could not import these records.");
    } finally {
      setBusy(false);
    }
  }
  async function exportRecords() {
    setBusy(true);
    setError("");
    try {
      const data = await apiFetch<WorkshopTransfer>(base + "/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "enmesh-workshop.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not export workshop records.");
    } finally {
      setBusy(false);
    }
  }
  const labels = useMemo(() => {
    const map = new Map<string, string>();
    if (!archive) return map;
    for (const file of archive.files) map.set("file:" + file.id, file.name);
    for (const p of archive.profiles) map.set(`profile:${p.source ?? archive.source}:${p.id}`, p.name);
    for (const h of archive.history) {
      map.set(`history:${h.source ?? archive.source}:${h.id}`, h.filename || h.printerName || "Finished print");
    }
    for (const s of archive.spools) map.set("spool:" + s.id, [s.brand, s.material, s.colorName].filter(Boolean).join(" "));
    for (const q of archive.queue) map.set("queue:" + q.id, map.get("file:" + q.fileId) || "Print record");
    for (const r of archive.runs) map.set("run:" + r.id, r.snapshot?.filename || map.get("file:" + r.fileId) || "Print record");
    return map;
  }, [archive]);
  const label = ({ kind, sourceId, source }: WorkshopTransferPreview["items"][number]) => {
    const key = kind === "profile" || kind === "history"
      ? `${kind}:${source ?? archive?.source}:${sourceId}`
      : `${kind}:${sourceId}`;
    return labels.get(key) ?? sourceId;
  };
  const ready = review?.items.filter((item) => item.kind !== "file" && item.status === "ready").length ?? 0;
  const matched = review?.items.filter((item) => item.kind === "file" && item.status === "ready").length ?? 0;
  const already = review?.counts.already ?? 0;
  const blocked = review?.counts.blocked ?? 0;
  return (
    <section aria-label="Move workshop records" className="space-y-5">
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 className="text-lg font-semibold">Move workshop records</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Save profiles, individual spools, queue cards and print history. Restore the original files before importing. Bulk inventory stays in this workspace.
        </p>
        {canManage && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void exportRecords()}>
              Export workshop
            </Button>
          </div>
        )}
      </div>
      {canManage && (
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <h2 className="text-lg font-semibold">Import an export</h2>
          <label className="mt-3 block text-sm font-medium" htmlFor="workshop-import">
            Enmesh workshop JSON
          </label>
          <input
            id="workshop-import"
            type="file"
            accept=".json,application/json"
            className="mt-2 block w-full min-w-0 text-sm"
            onChange={(event) => void choose(event.target.files?.[0])}
          />
          {name && <p className="mt-2 break-all text-sm text-muted-foreground">{name}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" disabled={!archive || busy} onClick={() => void preview()}>
              Preview import
            </Button>
            {review && (
              <Button type="button" disabled={!ready || busy || Boolean(applied)} onClick={() => void apply()}>
                Import ready records
              </Button>
            )}
          </div>
          {review && (
            <div aria-live="polite" className="mt-4 space-y-3">
              <p className="text-sm font-medium">
                {applied ? "Import checked" : "Review before import"} · {ready} ready to add · {matched} local{" "}
                {matched === 1 ? "file" : "files"} matched · {already} already here · {blocked} blocked
              </p>
              {applied && (
                <p role="status" className="text-sm">
                  {applied.added} added · {applied.skipped} skipped · {applied.blocked} blocked
                </p>
              )}
              <ul className="max-h-96 space-y-2 overflow-auto" aria-label="Import review">
                {review.items.map((item, index) => (
                  <li key={item.kind + item.sourceId + index} className="rounded-md border border-border p-3 text-sm">
                    <span className="font-medium">{item.kind}</span> ·{" "}
                    <span className="break-words">{label(item)}</span>
                    <p className="text-muted-foreground">
                      {item.status}
                      {item.reason ? " · " + item.reason : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Files must already be in Hub and match by checksum. Imported records do not include credentials, printer
            permissions or start commands.
          </p>
        </div>
      )}
      {canManage && (
        <section className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
            <h2 className="font-semibold">Saved printer profiles</h2>
            {templates.isError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load saved profiles.
              </p>
            )}
            {!templates.isPending && !templates.isError && !templates.data?.items.length && (
              <p className="mt-2 text-sm text-muted-foreground">No imported profiles yet.</p>
            )}
            <ul className="mt-3 space-y-2">
              {templates.data?.items.slice(page * 5, page * 5 + 5).map((item) => (
                <li key={item.source + item.sourceId} className="min-w-0 rounded-md border border-border p-3 text-sm">
                  <details>
                    <summary className="cursor-pointer break-words font-medium">{item.name}</summary>
                    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground">
                      {Object.entries(item.workshop)
                        .filter(([, value]) => value != null && value !== "")
                        .map(([key, value]) => (
                          <div key={key} className="col-span-2 grid min-w-0 grid-cols-[6rem_1fr] gap-2">
                            <dt className="capitalize">{key}</dt>
                            <dd className="min-w-0 break-words">
                              {typeof value === "object" ? JSON.stringify(value) : String(value)}
                            </dd>
                          </div>
                        ))}
                    </dl>
                  </details>
                </li>
              ))}
            </ul>
          </div>
          <div className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
            <h2 className="font-semibold">Imported print history</h2>
            {history.isError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load imported history.
              </p>
            )}
            {!history.isPending && !history.isError && !history.data?.items.length && (
              <p className="mt-2 text-sm text-muted-foreground">No imported history yet.</p>
            )}
            <ul className="mt-3 space-y-2">
              {history.data?.items.slice(page * 5, page * 5 + 5).map((item) => (
                <li key={item.source + item.sourceId} className="min-w-0 rounded-md border border-border p-3 text-sm">
                  <span className="break-words font-medium">{item.record.filename || "Finished print"}</span>
                  <p className="text-muted-foreground">
                    {item.record.outcome} · {item.record.printerName || "Printer unknown"} ·{" "}
                    {new Date(item.record.date).toLocaleDateString()}
                  </p>
                  {item.record.notes && <p className="mt-1 break-words">{item.record.notes}</p>}
                </li>
              ))}
            </ul>
          </div>
          {Math.max(templates.data?.items.length ?? 0, history.data?.items.length ?? 0) > 5 && (
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>
                Previous
              </Button>
              <span className="text-sm">Page {page + 1}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  (page + 1) * 5 >= Math.max(templates.data?.items.length ?? 0, history.data?.items.length ?? 0)
                }
                onClick={() => setPage((value) => value + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </section>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
