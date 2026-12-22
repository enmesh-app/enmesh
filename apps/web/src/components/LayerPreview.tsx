import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GcodePlate } from "@enmesh/shared";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import { api, type FileEntryDto } from "../lib/api.js";

function bounds(layers: GcodePlate["layers"]) {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity, low = Infinity, high = -Infinity;
  for (const { z, lines } of layers) {
    high = Math.max(high, z);
    low = Math.min(low, z);
    for (const [x, y, x2, y2] of lines) {
      left = Math.min(left, x, x2);
      right = Math.max(right, x, x2);
      bottom = Math.min(bottom, y, y2);
      top = Math.max(top, y, y2);
    }
  }
  return { x: (left + right) / 2, y: (top + bottom) / 2, z: (high + low) / 2,
    width: right - left, depth: top - bottom, height: high - low };
}

function LayerCanvas({ layers, index, stack }: {
  layers: GcodePlate["layers"]; index: number; stack: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useMemo(() => bounds(layers), [layers]);
  const [angle, setAngle] = useState(-0.6);
  const drag = useRef<number | null>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    function draw() {
      if (!ctx) return;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio);
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      // Orthographic projection. Keep the scale fixed while scrubbing through the stack.
      const cos = stack ? Math.cos(angle) : 1, sin = stack ? Math.sin(angle) : 0;
      const pitch = stack ? 0.61 : 1;
      const rise = stack ? Math.sqrt(1 - pitch * pitch) : 0;
      const width = Math.abs(cos) * box.width + Math.abs(sin) * box.depth;
      const height = (Math.abs(sin) * box.width + Math.abs(cos) * box.depth) * pitch + box.height * rise;
      const scale = 0.89 * Math.min(w / Math.max(width, 1), h / Math.max(height, 1));
      ctx.scale(ratio, ratio);
      ctx.translate(w / 2, h / 2);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (let i = stack ? 0 : index; i <= index; i++) {
        const layer = layers[i]!;
        const dz = (layer.z - box.z) * rise;
        const current = i === index;
        // Only use the extrusion segments that the slicer actually recorded.
        // Alternate fine contours so a dense stack retains visible layer lines.
        const light = 22 + 17 * i / Math.max(1, index) + (i % 2) * 5;
        ctx.strokeStyle = current ? "#86ffdf" : `hsl(175 72% ${light}% / 0.78)`;
        ctx.lineWidth = current ? (stack ? 1.8 : 1.35) : 0.7;
        ctx.beginPath();
        for (const [x1, y1, x2, y2] of layer.lines) {
          const x = x1 - box.x, y = y1 - box.y, u = x2 - box.x, v = y2 - box.y;
          ctx.moveTo((x * cos - y * sin) * scale, -((x * sin + y * cos) * pitch + dz) * scale);
          ctx.lineTo((u * cos - v * sin) * scale, -((u * sin + v * cos) * pitch + dz) * scale);
        }
        if (current && stack) {
          ctx.save();
          ctx.lineWidth = 3.3;
          ctx.strokeStyle = "#052022";
          ctx.stroke();
          ctx.restore();
        }
        ctx.stroke();
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    const frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [layers, index, box, angle, stack]);

  return <canvas ref={ref} aria-label={stack ? "3D layers. Drag or use arrow keys to rotate." : "2D layer"}
    tabIndex={stack ? 0 : undefined}
    className={"h-72 w-full shrink-0 focus-visible:outline-2 focus-visible:outline-teal-300 rounded-lg bg-[#0e1014] " + (stack ? "touch-none cursor-grab" : "")}
    onPointerDown={(event) => {
      if (!stack) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = event.clientX;
    }}
    onLostPointerCapture={() => { drag.current = null; }}
    onPointerMove={(event) => {
      if (drag.current === null || !stack) return;
      const dx = event.clientX - drag.current;
      drag.current = event.clientX;
      setAngle((a) => a + dx / 85);
    }}
    onKeyDown={(event) => {
      if (stack && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        setAngle(angle + (event.key === "ArrowLeft" ? -0.2 : 0.2));
      }
    }}
  />;
}

function Plate({ plate }: { plate: GcodePlate }) {
  const { info, layers } = plate;
  const [index, setIndex] = useState(Math.max(0, layers.length - 1));
  const [stack, setStack] = useState(true);
  const seconds = info.printTimeSeconds;
  const values = [
    ["Slicer", info.slicerName], ["Printer", info.printer], ["Profile", info.profile],
    ["Layer height", info.layerHeightMm && Number(info.layerHeightMm.toFixed(4)) + " mm"],
    ["Filament", [info.material, info.filamentGrams && info.filamentGrams.toFixed(2) + " g",
      info.filamentMm && info.filamentMm.toFixed(1) + " mm"].filter(Boolean).join(" · ")],
    ["Nozzle", info.nozzleC && info.nozzleC + " °C"], ["Bed", info.bedC && info.bedC + " °C"],
    ["Print time", seconds && [Math.floor(seconds / 3600) + "h", Math.floor(seconds % 3600 / 60) + "m",
      seconds % 60 + "s"].filter((part) => !part.startsWith("0")).join(" ")],
  ] as const;
  const layer = layers[index];
  return <>
    {layer ? <>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="slice-layer" className="text-xs tabular-nums">Layer {index + 1} of {layers.length} · Z {Number(layer.z.toFixed(4))} mm</label>
        <div className="flex gap-1">
          {[false, true].map((mode) => <Button key={String(mode)} size="sm" variant={stack === mode ? "primary" : "outline"}
            aria-pressed={stack === mode} onClick={() => setStack(mode)}>{mode ? "3D" : "2D"}</Button>)}
        </div>
      </div>
      <LayerCanvas layers={layers} index={index} stack={stack} />
      <input id="slice-layer" type="range" className="w-full accent-teal-500" min={1} max={layers.length}
        value={index + 1} onChange={(event) => setIndex(Number(event.target.value) - 1)} />
      <p className="text-xs text-muted-foreground">{stack ? "Drag to rotate. Teal marks the selected layer." : "Top view of the selected layer."}</p>
    </> : <p>No extrusion paths on this plate.</p>}
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 pt-1 text-xs">
      {values.map(([label, value]) => value ? <div key={label} className="contents">
        <dt className="text-muted-foreground">{label}</dt><dd className="break-words text-right">{value}</dd>
      </div> : null)}
    </dl>
  </>;
}

export function LayerPreview({ file, plateIndex, onPlateChange }: {
  file: FileEntryDto; plateIndex?: number | null; onPlateChange?: (index: number) => void;
}) {
  const [localPlate, setLocalPlate] = useState("0");
  const plate = plateIndex === undefined ? localPlate : plateIndex === null ? "none" : String(plateIndex);
  const ready = !!file.sha256 && file.extractedMetaJson.gcode?.sha256 === file.sha256;
  const query = useQuery({
    queryKey: ["gcode-preview", file.orgId, file.id, file.sha256],
    queryFn: () => api.gcodePreview(file.id, file.sha256!),
    enabled: ready,
    retry: false,
    gcTime: 0,
  });
  const data = query.data;
  const selectedIndex = plateIndex === null && data?.plates.length === 1 ? 0 : Number(plate);
  const selected = plate === "none" && data?.plates.length !== 1 ? undefined : data?.plates[selectedIndex];
  if (data && plateIndex === null && data.plates.length > 1) return <section aria-label="Layer preview" className="space-y-2 text-sm">
    <Select value={plate} onValueChange={value => onPlateChange?.(Number(value))}>
      <SelectTrigger aria-label="Slice plate"><SelectValue placeholder="Choose the matching slice plate" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="none" disabled>Choose the matching slice plate</SelectItem>
        {data.plates.map((p, i) => <SelectItem key={i} value={String(i)}>{p.name}</SelectItem>)}
      </SelectContent>
    </Select>
    <p role="status">Choose the plate that matches this plan before reviewing its layers and estimates.</p>
  </section>;
  if (!data || !selected) return <p role="status" className="text-sm text-muted-foreground">
    {query.isLoading ? "Loading layers…" : "No preview available. Check the processing job or download the file."}
  </p>;
  return <section aria-label="Layer preview" className="grid min-w-0 shrink-0 gap-2 text-sm">
    {data.plates.length > 1 && <Select value={plate} onValueChange={value => {
      if (plateIndex === undefined) setLocalPlate(value);
      else onPlateChange?.(Number(value));
    }}>
      <SelectTrigger aria-label="Plate"><SelectValue /></SelectTrigger>
      <SelectContent>{data.plates.map((p, i) => <SelectItem key={i} value={String(i)}>{p.name}</SelectItem>)}</SelectContent>
    </Select>}
    <Plate key={selectedIndex} plate={selected} />
    {data.simplified && <p className="text-xs text-muted-foreground">Approximate preview. Hub samples long paths and draws arcs as straight lines.</p>}
  </section>;
}
