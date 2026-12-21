import { journalTotals, type JournalRun } from "@enmesh/shared";

function shown(value: number | null, unit: string) {
  if (value === null) return "Unknown";
  const digits = value > 0 && value < 0.01 ? 3 : 2;
  return (value > 0 && value < 0.001 ? "<0.001" : value.toLocaleString(undefined, { maximumFractionDigits: digits })) + unit;
}

export function RunTotals({ items }: { items: JournalRun[] }) {
  const t = journalTotals(items);
  if (!items.length) return null;
  const reading = (result: typeof t.grams, unit: string, estimate?: typeof t.grams, scale = 1) => {
    const format = (n: number) => shown(n / scale, unit);
    return <>
      <dd className="text-lg font-semibold">{result.value === null ? "Unknown" : format(result.value)}</dd>
      <dd className="text-xs text-muted-foreground">{result.count} of {t.count} reported
        {estimate?.value != null && <span className="block">+ {format(estimate.value)} estimated for {estimate.count}</span>}
      </dd>
    </>;
  };
  return <section className="grid gap-2" aria-label="Print totals">
    <p className="text-xs font-medium">{t.first}{t.last !== t.first && " – " + t.last} UTC · {items.length} {items.length === 1 ? "record" : "records"}</p>
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border tabular-nums sm:grid-cols-3 xl:grid-cols-6">
      <div className="bg-card p-3"><dt>Full success</dt><dd className="text-lg font-semibold">{shown(t.rate, "%")}</dd>
        <dd className="text-xs text-muted-foreground">{t.successes} of {t.count} prints</dd></div>
      <div className="bg-card p-3"><dt>Print time</dt>{reading(t.seconds, " h", t.plannedSeconds, 3600)}</div>
      <div className="bg-card p-3"><dt>Material</dt>{reading(t.grams, " g", t.plannedGrams)}</div>
      <div className="bg-card p-3"><dt>Waste</dt>{reading(t.waste, " g")}</div>
      <div className="bg-card p-3"><dt>Energy</dt>{reading(t.energy, " kWh", t.plannedEnergy)}</div>
      <div className="bg-card p-3"><dt>Material per part</dt>
        <dd className="text-lg font-semibold">{shown(t.perPart, " " + t.currency)}</dd>
        <dd className="text-xs text-muted-foreground">{t.mixed ? "Mixed currencies" : t.parts.count < t.count ?
          "Missing part counts" : (t.parts.value ?? 0) + " usable parts"}</dd></div>
    </dl>
    <p className="text-xs text-muted-foreground">Totals include failures and partial prints. Only full prints count as successes.
      We exclude cancelled and unknown results. Cost needs all prices and part counts.</p>
  </section>;
}
