import type { PrintventoryRecord } from "@enmesh/shared";

const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function displayDate(value: string) {
  // Preserve dates without a time zone instead of guessing one.
  if (!/(Z|[+-]\d\d:\d\d)$/i.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : localTime.format(date);
}

export function SourceRecord({ record }: { record: PrintventoryRecord }) {
  const file = record.sourceFile;
  const label = file ? { printstash: "PrintStash", manyfold: "Manyfold", csv: "CSV" }[file.format] : "Printventory";
  const summary = [
    record.print_status === "printed" && record.print_count != null ? "" : record.print_status,
    record.print_count != null ? `${record.print_count} printed` : "",
    record.last_printed_at ? `Last print · ${displayDate(record.last_printed_at)}` : "",
  ].filter(Boolean).join(" · ");
  return (
    <section className="space-y-2 rounded-xl border border-border bg-background/50 p-4 text-xs [overflow-wrap:anywhere]">
      <h3 className="font-semibold text-primary">{label} · Imported history</h3>
      {file && <>
        <p className="font-mono">{file.path}</p>
        <p>{[file.modelId && "Model " + file.modelId, file.fileId && "File " + file.fileId,
          file.version && "Version " + file.version, file.revision, file.revisionStatus].filter(Boolean).join(" · ")}</p>
        {file.revisionNotes && <p className="whitespace-pre-wrap">{file.revisionNotes}</p>}
        {file.sha256 && <p className="font-mono text-muted-foreground">SHA-256 · {file.sha256}</p>}
        {(file.rightsHolder || file.usageRights || file.licenseSpdx) && <div className="space-y-1">
          <p className="font-medium">Reported rights (unverified)</p>
          {file.rightsHolder && <p>Rights holder · {file.rightsHolder}</p>}
          {file.usageRights && <p>Usage rights · {file.usageRights}</p>}
          {file.licenseSpdx && <p>SPDX · {file.licenseSpdx}</p>}
        </div>}
      </>}
      <p>{[record.designer, record.parentModel, record.favorite ? "Favorite" : "",
        record.rating ? `Rating ${record.rating}` : ""].filter(Boolean).join(" · ")}</p>
      {record.source && <p className="text-muted-foreground">{record.source}</p>}
      {record.notes && <p className="whitespace-pre-wrap">{record.notes}</p>}
      {!!record.tags.length && <p>Tags · {record.tags.join(", ")}</p>}
      {!!record.collections.length && <p>Collections · {record.collections.join(", ")}</p>}
      {record.license && <p>Reported license · {record.license} (unverified)</p>}
      {summary && <p className="text-muted-foreground">{summary}</p>}
      {record.printEvents.length > 0 && <details open>
        <summary className="cursor-pointer font-medium">Print attempts · {record.printEvents.length}</summary>
        <div className="max-h-64 overflow-y-auto">
          {record.printEvents.map((event, i) => (
            <div key={i} className="mt-2 space-y-1 border-t border-border pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className={event.outcome === "failed" ? "capitalize text-amber-400" : "capitalize"}>
                  {event.outcome}
                </span>
                <span>Quantity {event.quantity ?? "unknown"}</span>
                {event.printed_at && <span className="ml-auto text-muted-foreground">{displayDate(event.printed_at)}</span>}
              </div>
              {event.notes && <p className="whitespace-pre-wrap">{event.notes}</p>}
            </div>
          ))}
        </div>
      </details>}
    </section>
  );
}
