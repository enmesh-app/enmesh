import { useState } from "react";
import { currentSources, evidenceId, type Feature } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { api } from "../../lib/api.js";
import { ThreeViewer } from "../ThreeViewer.js";
import { card, Choice, field, type Editor } from "./fields.js";
import { Citation } from "./Citation.js";

function FeatureInput({ label, editor, value, set }: {
  label: string; editor: Editor; value: Feature; set: (feature: Feature) => void;
}) {
  const [known, setKnown] = useState(false);
  const files = editor.data.files;
  const file = files.find(f => f.id === value.fileId);
  const viewable = file && ["stl", "obj", "ply", "3mf", "glb", "gltf"].includes(file.format.toLowerCase());
  return <div className="grid min-w-0 gap-2">
    <label>{label}<input className={field} required maxLength={250} value={value.name}
      placeholder="Feature name" onChange={e => set({ ...value, name: e.target.value })} /></label>
    <Choice label={label + " file"} empty="Measure by hand" options={files.map(f => [f.id, f.path || f.filename])}
      value={value.fileId} onChange={id => {
        setKnown(false);
        set({ name: value.name, mm: 0, method: "manual", fileId: id || undefined,
          digest: files.find(f => f.id === id)?.sha256 ?? undefined });
      }} />
    {file && viewable && <>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={known} onChange={e => {
          setKnown(e.target.checked);
          if (!e.target.checked && value.method === "viewer") set({ ...value, mm: 0, method: "manual" });
        }} />I know the model scale in millimeters is correct.
      </label>
      {known && <ThreeViewer key={file.id} className="h-[390px] min-h-0 shrink-0" measurementUnit="mm"
        url={api.fileDownloadUrl(file.id)} format={file.format} defaultAutoRotate={false}
        onMeasure={mm => set({ ...value, mm, method: "viewer" })} />}
    </>}
    {file && (!viewable || !known) && <p className="text-xs">Unknown scale or unavailable geometry. Enter a manual value or leave this open.</p>}
    <label>{label} (mm) · {value.method}
      <input type="number" min="0" step="any" required className={field} value={value.mm || ""}
        onChange={e => set({ ...value, mm: Number(e.target.value), method: "manual" })} />
    </label>
  </div>;
}

const blank: Feature = { name: "", method: "manual", mm: 0 };
const difference = (a: Feature, b: Feature) => (b.mm - a.mm).toLocaleString(undefined, { maximumFractionDigits: 4 }) + " mm";

export function FeatureComparison({ editor }: { editor: Editor }) {
  const { data, plan, disabled } = editor;
  const [first, a] = useState(blank);
  const [second, b] = useState(blank);
  const [open, show] = useState(false);
  const [evidence, choose] = useState("");
  const [tolerance, setTolerance] = useState("");
  const entries = currentSources(data.records).flatMap(s => s.entries)
    .filter(e => e.item.kind !== "reply" || !e.item.reviewContext);
  const name = (value: Feature) => {
    const file = data.files.find(f => f.id === value.fileId);
    const changed = value.fileId && (!file || !value.digest || file.sha256 !== value.digest);
    return <p>{value.name} · {value.mm.toFixed(3)} mm · {value.method} {file?.filename}
      {changed && " · Review file revision"}</p>;
  };
  return <section className="grid min-w-0 gap-2 text-sm">
    <h3 className="font-semibold">Feature measurements</h3>
    {(plan.measurements ?? []).map(row => {
      const entry = entries.find(e => evidenceId(e) === row.evidence);
      return <div className={card} key={row.id}>
        {name(row.first)}{name(row.second)}
        <p>Difference · {difference(row.first, row.second)} · {row.tolerance === undefined ?
          "Tolerance unknown" : "Documented tolerance " + row.tolerance + " mm"}</p>
        {entry && <Citation entry={entry} />}
        {row.evidence && !entry && <p>Review the original evidence.</p>}
        {!disabled && <Button size="sm" variant="ghost" onClick={() =>
          editor.save({ ...plan, measurements: plan.measurements.filter(m => m.id !== row.id) })}>Remove comparison</Button>}
      </div>;
    })}
    {!open ? <Button variant="outline" disabled={disabled} onClick={() => show(true)}>Compare two features</Button> :
      <form className={card} onSubmit={event => {
        event.preventDefault();
        if (first.mm <= 0 || second.mm <= 0 || !first.name.trim() || !second.name.trim()) return;
        editor.save({ ...plan, measurements: [...(plan.measurements ?? []), { id: crypto.randomUUID(), first, second,
          evidence: evidence || undefined, tolerance: tolerance && evidence ? Number(tolerance) : undefined }] }, () => {
          a(blank); b(blank); choose(""); setTolerance(""); show(false);
        });
      }}>
        <fieldset disabled={disabled} className="grid min-w-0 gap-3">
        <p>Pick two points on each mating feature with Measure. Select Use distance to keep the measurement. Overall size alone cannot establish fit.</p>
        <FeatureInput label="First feature" editor={editor} value={first} set={a} />
        <FeatureInput label="Second feature" editor={editor} value={second} set={b} />
        <Choice label="Tolerance source" empty="No documented tolerance" value={evidence}
          options={entries.map(e => [evidenceId(e), e.item.text.slice(0, 160)])} onChange={v => { choose(v); setTolerance(""); }} />
        {evidence && <label>Documented tolerance (mm)<input type="number" min="0" step="any"
          className={field} value={tolerance} onChange={e => setTolerance(e.target.value)} /></label>}
        <p>{first.mm > 0 && second.mm > 0 ? "Second minus first · " + difference(first, second) : "Difference unknown"}</p>
        <Button type="submit" disabled={disabled || first.mm <= 0 || second.mm <= 0}>Save comparison</Button>
        <Button variant="ghost" onClick={() => show(false)}>Close</Button>
        </fieldset>
      </form>}
  </section>;
}
