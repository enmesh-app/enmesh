import { useState } from "react";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { columnLabels, suggestColumns, type Column, type Mapping, type Sample } from "./csv.js";

const identity: Column[] = ["path", "size", "sha256"];
const extra = (Object.keys(columnLabels) as Column[]).filter(k => !identity.includes(k));

export function CsvColumns({ sample, saved, busy, apply }: {
  sample: Sample; saved?: Mapping; busy: boolean; apply: (mapping: Mapping) => void;
}) {
  const [initial] = useState(() => saved ?? suggestColumns(sample.first));
  const [header, setHeader] = useState(initial.header);
  const [columns, setColumns] = useState<Mapping["columns"]>(saved?.columns ?? (initial.header ? initial.columns : {}));
  const positions = Object.values(columns);
  const duplicate = new Set(positions).size !== positions.length;
  const field = (key: Column) => (
    <div key={key} className="grid min-w-0 gap-1 text-xs">{columnLabels[key]}{key === "path" && " (required)"}
      <Select disabled={busy} value={String(columns[key] ?? "-")} onValueChange={value => {
        const next = { ...columns };
        if (value === "-") delete next[key]; else next[key] = Number(value);
        setColumns(next);
      }}>
        <SelectTrigger aria-label={columnLabels[key]} className="min-w-0 truncate"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="-">{key === "path" ? "Choose a column" : "Skip"}</SelectItem>
          {sample.first.map((v, i) => {
            const name = header ? v || "Unnamed" : "Column " + (i + 1);
            const example = header ? sample.second?.[i] : v;
            return <SelectItem key={i} value={String(i)}>
              <span className="block max-w-[min(48vw,10rem)] truncate" title={example}>
                {header && (i + 1) + " · "}{name}{example && " · " + example.slice(0, 48)}
              </span>
            </SelectItem>;
          })}
        </SelectContent>
      </Select>
    </div>
  );
  return <section className="space-y-3 rounded-xl border border-border bg-card p-4">
    <h3 className="font-medium">Match CSV columns</h3>
    <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" className="accent-primary" checked={header} disabled={busy}
        onChange={event => { setHeader(event.target.checked); setColumns(event.target.checked ? initial.columns : {}); }} />
      First row contains column names
    </label>
    <div className="grid gap-3 sm:grid-cols-3">{identity.map(field)}</div>
    <details open={extra.some(key => initial.columns[key] != null)}>
      <summary className="cursor-pointer text-xs text-muted-foreground">Details and rights · {extra.filter(key => columns[key] != null).length} mapped</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">{extra.map(field)}</div>
    </details>
    {duplicate && <p role="alert">Choose each column only once.</p>}
    <Button size="sm" disabled={busy || duplicate || columns.path == null} onClick={() => apply({ header, columns })}>
      Use these columns
    </Button>
  </section>;
}
