import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { materialTotals, RecordMaterialsSchema, spoolLabel, type Attempt, type RecordMaterials } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { api } from "../../lib/api.js";
import { Choice, field } from "./fields.js";

function money(value: number | null, currency: string | null) {
  if (value === null) return "Unknown";
  if (value > 0 && value < 0.001) return "<0.001 " + currency;
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + " " + currency;
}

export function BuildCosts({ totals }: { totals: ReturnType<typeof materialTotals> }) {
  if (!totals.attempts) return null;
  return <div className="grid min-w-0 gap-2 rounded-lg bg-muted/60 p-3 tabular-nums">
    <p className="font-medium">Material cost · {totals.attempts} finished {totals.attempts === 1 ? "attempt" : "attempts"}</p>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[
        ["Material used", totals.grams === null ? "Unknown" : totals.grams + " g"],
        ["Total cost", money(totals.cost, totals.currency)],
        ["Usable parts", totals.usable],
        ["Per usable part", totals.usable ? money(totals.perPart, totals.currency) : "No usable parts"],
      ].map(([label, value]) => <div key={label}>
        <dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-semibold">{value}</dd>
      </div>)}
    </dl>
    <p className="text-xs text-muted-foreground">The average includes failed prints.
      {totals.mixed ? " Hub cannot combine different currencies." :
        totals.cost === null && " Each spool needs grams and a price for the total cost."}</p>
  </div>;
}

const blank = () => ({ key: crypto.randomUUID(), filamentId: "", name: "", grams: "", pricePerKg: "" });
const numberOrNull = (value: string) => value === "" ? null : Number(value);

export function AttemptMaterials({ model, orgId, row, disabled, currency }: {
  model: string; orgId: string; row: Attempt; disabled: boolean; currency: string | null;
}) {
  const [lines, setLines] = useState<ReturnType<typeof blank>[]>([]);
  const [code, setCode] = useState(currency ?? "");
  const client = useQueryClient();
  const stock = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments, enabled: !!lines.length });
  const save = useMutation({
    mutationFn: (input: RecordMaterials) => api.recordMaterials(model, row.buildId, input),
    onSuccess: () => client.invalidateQueries({ queryKey: ["guide", orgId, model] }),
  });
  if (row.materials) {
    const totals = materialTotals([row]);
    return <div className="grid gap-1 border-t border-border pt-2 text-xs">
      {row.materials.spools.map((s, i) => <p key={i}>{s.name} · {s.grams === null ? "Unknown weight" : s.grams + " g"}
        {" · "}{s.pricePerKg === null ? "Unknown price" : money(s.pricePerKg, totals.currency) + "/kg"}</p>)}
      <p className="font-medium">Attempt cost · {money(totals.cost, totals.currency)}</p>
    </div>;
  }
  if (!lines.length) return disabled ? null : <Button size="sm" variant="outline"
    onClick={() => { setLines([blank()]); setCode(currency ?? ""); }}>Record material</Button>;
  const names = lines.map(s => s.filamentId || "manual:" + s.name.trim().toLowerCase());
  const duplicate = new Set(names).size !== names.length;
  const priced = lines.some(line => line.pricePerKg !== "");
  const input = RecordMaterialsSchema.safeParse({ attemptId: row.id, currency: priced ? code : null,
    spools: lines.map(line => ({
      filamentId: line.filamentId || null, name: line.filamentId ? undefined : line.name,
      grams: numberOrNull(line.grams), pricePerKg: numberOrNull(line.pricePerKg),
    })) });
  return <form className="grid min-w-0 gap-2 border-t border-border pt-2" onSubmit={event => {
    event.preventDefault();
    if (input.success && !disabled && !save.isPending) save.mutate(input.data);
  }}>
    <p>Enter the total for all copies, including waste. Leave unknown amounts blank.</p>
    {stock.error && <p role="alert">Hub cannot load inventory. You can still enter a spool name.</p>}
    {lines.map((line, index) => {
      const update = (changes: Partial<typeof line>) => setLines(lines.map(s => s === line ? { ...s, ...changes } : s));
      return <fieldset key={line.key} disabled={disabled || save.isPending} className="grid min-w-0 gap-2 rounded-lg bg-muted/40 p-2">
        <Choice label={"Spool " + (index + 1)} empty="Enter a name" value={line.filamentId}
          options={(stock.data?.items ?? []).map(s => [s.id, spoolLabel(s)])}
          onChange={filamentId => update({ filamentId })} />
        {!line.filamentId && <label>Spool name<input className={field} required maxLength={120}
          value={line.name} onChange={e => update({ name: e.target.value })} /></label>}
        <div className="grid grid-cols-2 gap-2">
          <label>Actual grams<input className={field} type="number" min="0" max="1000000" step="0.001"
            value={line.grams} onChange={e => update({ grams: e.target.value })} /></label>
          <label>Price per kg<input className={field} type="number" min="0" max="1000000" step="0.001"
            value={line.pricePerKg} onChange={e => update({ pricePerKg: e.target.value })} /></label>
        </div>
        {lines.length > 1 && <Button type="button" size="sm" variant="ghost"
          onClick={() => setLines(lines.filter(s => s !== line))}>Remove spool</Button>}
      </fieldset>;
    })}
    {lines.length < 64 && <Button type="button" size="sm" variant="outline" disabled={save.isPending}
      onClick={() => setLines([...lines, blank()])}>Add spool</Button>}
    {priced && <label>Currency code<input className={field} required pattern="[A-Za-z]{3}" placeholder="USD" maxLength={3}
      value={code} onChange={e => setCode(e.target.value.toUpperCase())} /></label>}
    {priced && currency && code !== currency && <p>The other attempts use {currency}. Hub cannot combine currencies.</p>}
    {duplicate && <p role="alert">Use each spool once. Give separate spools different names.</p>}
    <p className="text-xs text-muted-foreground">You cannot edit this record after you save it. Stock levels stay the same.</p>
    {save.error && <p role="alert">{save.error.message}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={disabled || !input.success || save.isPending}>Save material</Button>
      <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => { setLines([]); save.reset(); }}>Cancel</Button>
    </div>
  </form>;
}
