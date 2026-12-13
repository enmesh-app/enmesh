import { useRef, useState } from "react";
import type { ProjectReport } from "@enmesh/shared";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";

type Preset = { kind: "printer" | "material"; name: string; material?: string };
function name(value: unknown) {
  return typeof value === "string" && value.trim() && value.length <= 256 && !/[\x00-\x1f]/.test(value) ? value.trim() : undefined;
}

// Read identity fields only. Do not retain commands or import quality and machine settings.
export function presets(text: string): Preset[] {
  const list: Preset[] = [];
  if (text.trimStart().startsWith("{")) {
    const data = JSON.parse(text);
    const id = name(data.name);
    if (id && data.type === "machine") list.push({ kind: "printer", name: id });
    if (id && data.type === "filament") list.push({ kind: "material", name: id,
      material: name(Array.isArray(data.filament_type) ? data.filament_type[0] : data.filament_type) });
  } else {
    for (const [, kind, id] of text.matchAll(/^\[(printer|filament):([^\]\r\n]+)\]\s*$/gm)) {
      if (name(id)) list.push({ kind: kind === "printer" ? "printer" : "material", name: name(id)! });
      if (list.length > 256) throw new Error();
    }
  }
  if (!list.length) throw new Error();
  return list;
}

function Mapping({ source, choices, material, approve }: {
  source: string; choices: Preset[]; material?: string; approve: (value?: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const [approved, setApproved] = useState(false);
  const preset = choices.find(p => p.name === selected);
  const conflict = preset && choices.filter(p => p.name === selected).length > 1;
  const mismatch = material && preset?.material && material.toLowerCase() !== preset.material.toLowerCase();
  return <div className="space-y-1 border-t border-border pt-2">
    <p className="break-all">{source}</p>
    {choices.length ? <Select value={selected} onValueChange={id => { setSelected(id); setApproved(false); approve(); }}>
      <SelectTrigger aria-label={source} className="max-w-full"><SelectValue placeholder="Choose installed preset" /></SelectTrigger>
      <SelectContent>{[...new Set(choices.map(p => p.name))].map(id =>
        <SelectItem key={id} value={id}>{id}</SelectItem>)}</SelectContent>
    </Select> : <p>No matching preset type.</p>}
    {conflict ? <p role="alert">Duplicate name. Load a single preset with this name.</p> :
      mismatch ? <p role="alert">Material conflict with {preset?.material}. Choose another preset.</p> :
      preset && <>
        {material !== undefined && !preset.material && <p>Target material unknown. Review it in the slicer.</p>}
        <Button variant="outline" size="sm" onClick={() => { approve(approved ? undefined : selected); setApproved(!approved); }}>
          {approved ? "Remove approval" : "Approve mapping"}
        </Button>
      </>}
  </div>;
}

export function ProjectPresets({ layout }: { layout: NonNullable<ProjectReport["layout"]> }) {
  const [profiles, setProfiles] = useState<Preset[]>([]);
  const [error, setError] = useState(false);
  const [approved, setApproved] = useState<Record<string, string | undefined>>({});
  const run = useRef(0);
  const sources = [{ source: "Printer · " + (layout.printer || "unknown"), kind: "printer", material: undefined },
    ...layout.materials.map((m, i) => ({ source: `Slot ${i+1} · ${m || "unknown"}`, kind: "material", material: m }))];
  const saved = Object.entries(approved).filter(([, value]) => value);
  async function load(files: File[]) {
    const index = ++run.current;
    setProfiles([]); setApproved({}); setError(false);
    if (!files.length) return;
    try {
      if (files.length > 32 || files.reduce((sum, f) => sum + f.size, 0) > 2_097_152) throw new Error();
      const result = (await Promise.all(files.map(async f => presets(await f.text())))).flat();
      if (result.length > 256) throw new Error();
      if (index === run.current) setProfiles(result);
    } catch { if (index === run.current) setError(true); }
  }
  return <details className="space-y-2 rounded-lg border border-border p-3 text-xs">
    <summary className="cursor-pointer text-sm font-medium">Match local presets</summary>
    <p>Choose exported Orca or Bambu JSON presets or a PrusaSlicer INI bundle. Files stay in this browser.</p>
    <p>Apply approved names in the slicer. Hub cannot guarantee fit or transfer machine commands.</p>
    <input aria-label="Preset files" className="w-full" type="file" accept=".json,.ini" multiple
      onChange={e => void load(Array.from(e.currentTarget.files ?? []))} />
    {error && <p role="alert">Choose up to 32 supported files with up to 256 presets and 2 MiB total.</p>}
    {!layout.materials.length && <p>Source materials unknown.</p>}
    {!!profiles.length && sources.map(({ source, kind, material }) => <Mapping key={run.current + source} source={source}
      choices={profiles.filter(p => p.kind === kind)} material={material} approve={value => setApproved(a => ({ ...a, [source]: value }))} />)}
    {!!saved.length && <a className="block underline" download="approved-presets.txt"
      href={"data:text/plain;charset=utf-8," + encodeURIComponent(saved.map(([s,v]) => s + " → " + v).join("\n"))}>
      Download approved mappings ({saved.length})
    </a>}
  </details>;
}
