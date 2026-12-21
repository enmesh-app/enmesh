import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Button, Input } from "@enmesh/ui";
import { arrangeLayout, itemSize, layoutWarnings, type DimensionsMm, type PlateLayout, type PlatePlan } from "@enmesh/shared";
import { api, type FileEntryDto } from "../../lib/api.js";
import { exportLayoutStl, loadLayoutGeometry, type LayoutSource } from "./PlateLayoutGeometry.js";

type Props = { file: FileEntryDto; plan: PlatePlan; bed: DimensionsMm | null; onChange: (patch: Partial<PlatePlan>) => void };
const nice = (n: number) => Number(n.toFixed(1));

export function PlateLayoutEditor({ file, plan, bed, onChange }: Props) {
  const [sources, setSources] = useState<LayoutSource[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const grid = useId();
  const [handoff, setHandoff] = useState<{ layout: PlateLayout; uri: string | null }>();
  const drag = useRef<{ id: string; startX: number; startY: number; x: number; y: number } | null>(null);
  const geometryRef = useRef<LayoutSource[]>([]);
  const layout = plan.layout;
  useEffect(() => {
    let active = true;
    setSources([]);
    setError("");
    void loadLayoutGeometry(file, plan.plateIndex).then(items => {
      if (!active) { items.forEach(item => item.geometry.dispose()); return; }
      geometryRef.current = items;
      setSources(items);
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "Cannot read geometry."); });
    return () => { active = false; geometryRef.current.forEach(item => item.geometry.dispose()); geometryRef.current = []; };
  }, [file.id, file.sha256, plan.plateIndex]);
  const initial = useMemo<PlateLayout | null>(() => {
    if (!sources.length) return null;
    const imported: PlateLayout = { items: sources.map((source, sourceIndex) => ({
      id: crypto.randomUUID(), sourceIndex, name: source.name, dimensions: source.dimensions,
      x: source.dimensions.x / 2, y: source.dimensions.y / 2, rotationDegrees: 0, scale: 1,
    })) };
    return bed ? arrangeLayout(imported, bed) ?? imported : imported;
  }, [sources, bed]);
  const current = layout ?? initial;
  const warnings = current ? layoutWarnings(current, bed) : [];
  const stale = plan.sourceId !== file.id || (!!plan.sourceSha256 && !!file.sha256 && plan.sourceSha256 !== file.sha256);
  const invalid = !bed || stale || warnings.length > 0;
  const save = (next: PlateLayout) => { setConfirmed(false); onChange({ layout: next, sliceId: null, sliceSha256: null }); };
  function update(id: string, patch: Partial<PlateLayout["items"][number]>) {
    if (!current) return;
    save({ items: current.items.map(item => item.id === id ? { ...item, ...patch } : item) });
  }
  async function exportCopy(toInbox = false) {
    if (!current || invalid || !confirmed || !sources.length) return;
    setBusy(true);
    try {
      const result = exportLayoutStl(current, sources);
      // Even an untouched preview can have a different placement from the source.
      if (!layout) onChange({ layout: current, sliceId: null, sliceSha256: null });
      const name = file.filename.replace(/\.(stl|3mf)$/i, "") + "-layout.stl";
      if (toInbox && plan.slicer) {
        const copy = await api.uploadFile(new File([result], name, { type: "model/stl" }));
        const link = await api.createSlicerToken(copy.fileEntry.id, { slicer: plan.slicer, format: "original" });
        setHandoff({ layout: current, uri: link.slicerUri });
        setError("");
        return;
      }
      const href = URL.createObjectURL(result);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The layout copy could not be exported."); }
    finally { setBusy(false); }
  }
  const previewBed = bed ?? (current ? {
    x: Math.max(100, ...current.items.map(item => item.x + itemSize(item).x / 2)),
    y: Math.max(100, ...current.items.map(item => item.y + itemSize(item).y / 2)), z: 100,
  } : { x: 100, y: 100, z: 100 });
  function dragMove(event: PointerEvent<SVGGElement>) {
    if (!drag.current || !current) return;
    const svg = event.currentTarget.ownerSVGElement;
    if (!svg) return;
    // The SVG can have side margins. Use the viewBox transform and the same
    // bottom-left origin as the exported STL.
    const transform = svg.getScreenCTM();
    if (!transform?.a || !transform.d) return;
    update(drag.current.id, {
      x: nice(drag.current.x + (event.clientX - drag.current.startX) / transform.a),
      y: nice(drag.current.y - (event.clientY - drag.current.startY) / transform.d),
    });
  }
  return <section aria-label="Plate layout" className="space-y-3 rounded-lg border border-border p-3 text-sm">
    <div>
      <h3 className="font-semibold">Arrange a geometry copy</h3>
      <p className="text-muted-foreground">Move, turn, resize or copy a part. Export a separate STL to slice in your preferred slicer. The source stays intact.</p>
      <p className="text-muted-foreground">The copy contains geometry only. Check colors, supports, material slots, plate settings and fit in the slicer. This is not a sliced file.</p>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {stale && <p role="alert" className="text-destructive">The source file changed. Review it again before exporting a layout.</p>}
    {!bed && <p role="status">Choose a printer with known bed dimensions before exporting this layout.</p>}
    {Math.max(file.plateCount ?? 0, file.extractedMetaJson.plates?.length ?? 0) > 1 &&
      <p className="text-muted-foreground">Editing geometry from the selected plate only. Other plates stay in the original project.</p>}
    {sources.length > 0 && current && <>
      <svg role="img" aria-label="Top view of the plate layout" viewBox={`0 0 ${previewBed.x} ${previewBed.y}`}
        className="max-h-72 w-full rounded-lg border border-border bg-slate-950" style={{ aspectRatio: `${previewBed.x} / ${previewBed.y}` }}>
        <defs><pattern id={grid} width="10" height="10" patternUnits="userSpaceOnUse">
          <path d="M 0 10 V 0 H 10" fill="none" stroke="#334155" strokeWidth=".6" />
        </pattern></defs>
        <rect width={previewBed.x} height={previewBed.y} fill={`url(#${grid})`} stroke="#64748b" strokeWidth="1" />
        {current.items.map((item, index) => {
          const size = itemSize(item);
          return <g key={item.id} style={{ cursor: "grab", touchAction: "none" }}
            onPointerDown={event => { drag.current = { id: item.id, startX: event.clientX, startY: event.clientY,
              x: item.x, y: item.y }; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={dragMove}
            onPointerUp={event => { drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={() => { drag.current = null; }} transform={`translate(${item.x} ${previewBed.y - item.y})`}>
            <rect x={-size.x/2} y={-size.y/2} width={size.x} height={size.y} fill="transparent" stroke="#94a3b8" strokeDasharray="2 2" strokeWidth=".6" />
            <rect transform={`rotate(${-item.rotationDegrees})`} x={-item.dimensions.x * item.scale/2} y={-item.dimensions.y * item.scale/2}
              width={item.dimensions.x * item.scale} height={item.dimensions.y * item.scale}
              fill="#14b8a6" fillOpacity=".4" stroke="#5eead4" strokeWidth="1" />
            <text textAnchor="middle" dominantBaseline="middle" fill="#fff" fontSize="7" pointerEvents="none">{index + 1}</text></g>;
        })}
      </svg>
      <p className="text-xs text-muted-foreground">{bed ? `Bed ${bed.x} × ${bed.y} mm` : "Preview"} · 10 mm grid · Drag a numbered part or enter its center below. The dashed box shows the space used for fit checks.</p>
      <div className="space-y-2">
        {current.items.map((item, index) => <div key={item.id} className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2"><strong className="truncate">{index + 1}. {item.name}</strong>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" disabled={current.items.length >= 200} onClick={() =>
                save({ items: [...current.items, { ...item, id: crypto.randomUUID(), x: item.x + 5, y: item.y + 5 }] })}>Duplicate</Button>
              {current.items.length > 1 && <Button size="sm" variant="ghost" onClick={() =>
                save({ items: current.items.filter(copy => copy.id !== item.id) })}>Remove</Button>}
            </div>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([
              ["X (mm)", "x", -10_000, 10_000], ["Y (mm)", "y", -10_000, 10_000],
              ["Turn (°)", "rotationDegrees", -360, 360], ["Scale", "scale", 0.1, 10],
            ] as const).map(([label, key, min, max]) => <label key={key} className="min-w-0 text-xs">{label}
              <Input type="number" className="mt-1 w-full" step={key === "scale" ? 0.1 : 1} min={min} max={max}
                value={nice(item[key])} onChange={event => {
                  const value = event.target.valueAsNumber;
                  if (Number.isFinite(value) && value >= min && value <= max) update(item.id, { [key]: value });
                }} />
            </label>)}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{nice(itemSize(item).x)} × {nice(itemSize(item).y)} × {nice(itemSize(item).z)} mm</p>
        </div>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!bed} onClick={() => {
          const result = bed && arrangeLayout(current, bed);
          if (result) { setError(""); save(result); }
          else setError("These parts do not fit the known bed. Review size and copies.");
        }}>Arrange automatically</Button>
        {layout && <Button size="sm" variant="ghost" onClick={() => {
          setConfirmed(false); onChange({ layout: null, sliceId: null, sliceSha256: null });
        }}>Reset layout</Button>}
      </div>
      {warnings.map(warning => <p key={warning} role="alert" className="text-amber-500">{warning}</p>)}
      {!warnings.length && bed && <p role="status">All conservative bounds fit the known bed.</p>}
      <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} disabled={invalid}
        onChange={event => setConfirmed(event.target.checked)} />
        <span>I will check the exported STL in my slicer before printing.</span></label>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={busy || invalid || !confirmed}
          onClick={() => void exportCopy()}>Download geometry copy</Button>
        {plan.slicer && <Button size="sm" disabled={busy || invalid || !confirmed}
          onClick={() => void exportCopy(true)}>Save copy to Inbox for slicer</Button>}
        {handoff?.layout === current && confirmed && !invalid && (handoff.uri
          ? <a className="text-primary underline" href={handoff.uri}>Open layout in slicer</a>
          : <span role="status">Open the saved STL from the Managed Inbox.</span>)}
      </div>
    </>}
    {!sources.length && !error && <p role="status">Reading source geometry…</p>}
  </section>;
}
