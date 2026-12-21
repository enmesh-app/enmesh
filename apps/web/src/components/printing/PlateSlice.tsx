import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isGcodeFile, plateChoices, SLICER_PROTOCOLS, type PlatePlan, type PlateSuccess, type SlicerId } from "@enmesh/shared";
import { Button, Input } from "@enmesh/ui";
import { api, type FileEntryDto } from "../../lib/api.js";
import { LayerPreview } from "../LayerPreview.js";
import { ProjectHandoff } from "../ProjectHandoff.js";
import { selectedPlateId } from "./PlateLayoutGeometry.js";
import { PrintSelect } from "./PrintControls.js";

type Props = {
  active?: boolean; onWorking?: (busy: boolean) => void;
  orgId: string; studio: string | null; file: FileEntryDto; slice: FileEntryDto | null;
  files: FileEntryDto[]; modelSetId: string | null; plan: PlatePlan; last: PlateSuccess | null;
  onChange: (patch: Partial<PlatePlan>) => void; onSlice: (file: FileEntryDto | null) => void;
};
const money = (value: number) => value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const number = (value: string, max: number, min = 0) => value === "" ? null :
  Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : null;

export function PlateSlice({ active = true, onWorking, orgId, studio, file, slice, files, modelSetId, plan, last, onChange, onSlice }: Props) {
  const [handoff, setHandoff] = useState<"orcaslicer" | "bambustudio" | "prusaslicer" | null>(null);
  const [projectPlate, setProjectPlate] = useState<number>();
  const [token, setToken] = useState<{ uri: string | null; download: string; expires: string } | null>(null);
  const [upload, setUpload] = useState<File | null>(null);
  const [uploaded, setUploaded] = useState<FileEntryDto | null>(null);
  const [pending, setPending] = useState<{ id: string; sourceId: string; sourceHash: string | null; modelSetId: string | null; jobId: string } | null>(null);
  const linked = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { onWorking?.(busy || !!pending); }, [busy, pending, onWorking]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = useQuery({
    queryKey: ["returned-slice-index", orgId, pending?.id],
    queryFn: () => api.getFile(pending!.id),
    enabled: !!pending,
    retry: false,
    refetchInterval: query => {
      const entry = query.state.data?.entry;
      return entry?.sha256 && entry.extractedMetaJson.gcode?.sha256 === entry.sha256 ? false : 2000;
    },
  });
  const jobs = useQuery({
    queryKey: ["returned-slice-job", orgId, pending?.jobId],
    queryFn: api.listJobs, enabled: !!pending,
    retry: false,
    refetchInterval: query => query.state.data?.items.find(job => job.id === pending?.jobId)?.status === "failed" ? false : 3000,
  });
  const refreshed = refresh.data?.entry;
  const indexed = refreshed?.sha256 && refreshed.extractedMetaJson.gcode?.sha256 === refreshed.sha256 ? refreshed : null;
  const failedJob = jobs.data?.items.find(job => job.id === pending?.jobId)?.status === "failed";
  useEffect(() => {
    if (!pending || !failedJob || indexed) return;
    setError("Indexing failed. Check the upload job and try the original file or upload another slice.");
    setPending(null);
  }, [pending, failedJob, indexed]);
  useEffect(() => {
    if (!pending || !indexed || linked.current === pending.id) return;
    linked.current = pending.id;
    setUploaded(indexed);
    onSlice(indexed);
    if (pending.modelSetId && pending.modelSetId === modelSetId && pending.sourceHash && pending.sourceId === file.id && pending.sourceHash === file.sha256) {
      void api.linkGcode(pending.modelSetId, {
        fileEntryId: indexed.id, sha256: indexed.sha256!, sourceFileEntryId: pending.sourceId,
        sourceSha256: pending.sourceHash,
      }).then(() => setNotice("Slice linked to this source. Review its plate and settings."))
        .catch(cause => setError(cause instanceof Error ? cause.message : "Could not link the slice. Select it again after checking the source."));
    } else setNotice("Slice indexed. Review its source and settings.");
    setPending(null);
  }, [pending, indexed, modelSetId, file.id, file.sha256, onSlice]);
  const slices = [...new Map([file, ...files, ...(slice ? [slice] : []), ...(uploaded ? [uploaded] : []), ...(indexed ? [indexed] : [])]
    .filter(value => isGcodeFile(value) && value.sha256).map(value => [value.id, value])).values()];
  const selected = slices.find(value => value.id === plan.sliceId) ?? slice ?? (isGcodeFile(file) ? file : null);
  const sourcePlate = plateChoices(file).findIndex(value => value.index === plan.plateIndex);
  const slicePlate = plan.slicePlate ?? (selected?.id === file.id && sourcePlate >= 0 ? sourcePlate :
    selected?.extractedMetaJson.gcode?.plates.length === 1 ? 0 : null);
  const info = slicePlate === null ? undefined : selected?.extractedMetaJson.gcode?.plates[slicePlate];
  const grams = plan.grams ?? info?.filamentGrams ?? null;
  const minutes = plan.minutes ?? (info?.printTimeSeconds == null ? null : Math.ceil(info.printTimeSeconds / 60));
  const cost = grams != null && plan.costPerKg != null ? grams * plan.costPerKg / 1000 : null;
  const prior = last?.plan;
  const differences = [
    plan.process && prior?.process && plan.process !== prior.process && "process",
    plan.slicer && prior?.slicer && plan.slicer !== prior.slicer && "slicer",
    selected?.sha256 && prior?.sliceSha256 && prior.sliceSha256 !== selected.sha256 && "slice",
    selected?.sha256 && prior?.slicePlate != null && slicePlate !== prior.slicePlate && "slice plate",
    plan.grams != null && prior?.grams != null && plan.grams !== prior.grams && "material estimate",
    plan.minutes != null && prior?.minutes != null && plan.minutes !== prior.minutes && "print time",
    plan.costPerKg != null && prior?.costPerKg != null && plan.costPerKg !== prior.costPerKg && "material price",
  ].filter(Boolean);

  async function openSlicer() {
    setBusy(true); setError(""); setToken(null);
    try {
      const target = plan.slicer;
      if (!target) return;
      if (file.format === "3mf" && target !== "cura") {
        if (plateChoices(file).length > 1) {
          const inventory = await api.prepareProject(file.id, target);
          const choices = inventory.report.layout?.choices ?? [];
          setProjectPlate(selectedPlateId(file, plan.plateIndex, choices));
        }
        setHandoff(target);
      } else {
        const prepared = await api.createSlicerToken(file.id, { slicer: target });
        setToken({ uri: prepared.slicerUri, download: prepared.downloadPath, expires: prepared.expiresAt });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the slicer. Download the original file.");
    } finally { setBusy(false); }
  }

  async function importSlice() {
    if (!upload) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.uploadFile(upload);
      if (!isGcodeFile(result.fileEntry)) throw new Error("Choose a G-code file.");
      setUploaded(result.fileEntry);
      if (result.fileEntry.sha256 && result.fileEntry.extractedMetaJson.gcode?.sha256 === result.fileEntry.sha256) {
        onSlice(result.fileEntry);
        if (modelSetId && file.sha256) {
          await api.linkGcode(modelSetId, {
            fileEntryId: result.fileEntry.id, sha256: result.fileEntry.sha256,
            sourceFileEntryId: file.id, sourceSha256: file.sha256,
          });
          setNotice("Slice linked to this source and ready for review. The original stays intact.");
        } else setNotice("Slice selected. Review its source and settings before printing.");
      } else {
        setPending({ id: result.fileEntry.id, sourceId: file.id, sourceHash: file.sha256, modelSetId, jobId: result.job.id });
        onSlice(result.fileEntry);
        setNotice("Upload received. Waiting for the G-code index here.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not import the slice.");
    } finally { setBusy(false); }
  }

  // Keep the import and indexing queries alive on the other tabs.
  if (!active) return null;
  return <section aria-label="Slice and process" className="min-w-0 space-y-3 rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Slice and process</h3>
      {studio && <a href={studio} target="_blank" rel="noopener noreferrer" className="text-sm text-primary underline">Open Studio</a>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><span className="text-xs">Preferred slicer</span>
        <PrintSelect label="Preferred slicer" value={plan.slicer ?? "none"}
          options={[{ value: "none", label: "Choose a slicer" }, ...SLICER_PROTOCOLS.map(value => ({ value: value.id, label: value.name }))]}
          onChange={value => { onChange({ slicer: value === "none" ? null : value as SlicerId }); setToken(null); }} />
      </div>
      <label className="space-y-1 text-xs">Process preset
        <Input value={plan.process} maxLength={80} placeholder="Choose in the slicer"
          onChange={event => onChange({ process: event.target.value })} />
      </label>
    </div>
    {!isGcodeFile(file) && <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!plan.slicer || busy} onClick={() => void openSlicer()}>Open source in slicer</Button>
      <a className="inline-flex items-center text-sm text-primary underline" href={api.fileDownloadUrl(file.id)} download={file.filename}>Download original</a>
    </div>}
    {token && <div className="flex flex-wrap gap-2 text-sm">
      {token.uri && <a className="text-primary underline" href={token.uri}>Open in slicer</a>}
      <a className="text-primary underline" href={token.download}>Download handoff file</a>
      <span className="text-muted-foreground">Links expire {new Date(token.expires).toLocaleTimeString()}.</span>
    </div>}
    {handoff && <ProjectHandoff id={file.id} filename={file.filename} target={handoff}
      initialPlate={projectPlate} close={() => setHandoff(null)} />}
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-xs text-muted-foreground">Export G-code from your slicer, then upload it here. The source stays intact.</p>
      <label className="block text-xs">Import returned G-code
        <Input type="file" accept=".gcode,.gco,.bgcode,.gcode.3mf" onChange={event => setUpload(event.target.files?.[0] ?? null)} />
      </label>
      <Button size="sm" variant="outline" disabled={!upload || busy || !!pending} onClick={() => void importSlice()}>Upload and review</Button>
      <PrintSelect disabled={busy} label="Selected G-code" value={selected?.id ?? "none"}
        options={[{ value: "none", label: "No G-code selected" }, ...slices.map(value => ({ value: value.id, label: value.filename }))]}
        onChange={id => { setPending(null); setNotice(""); onSlice(slices.find(value => value.id === id) ?? null); }} />
      {selected && <p className="break-all text-xs text-muted-foreground">{selected.filename} · {selected.sha256?.slice(0, 12)} · Review the printer and material before printing.</p>}
      {pending && <p role="status" className="text-xs">Indexing returned G-code…</p>}
      {selected && !selected.extractedMetaJson.gcode && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => { setBusy(true); void api.getFile(selected.id).then(({ entry }) => {
          setUploaded(entry);
          if (entry.sha256 && entry.sha256 === entry.extractedMetaJson.gcode?.sha256) onSlice(entry);
          setNotice(entry.extractedMetaJson.gcode ? "Slice metadata refreshed." : "Still processing the slice. Try again shortly.");
        }).catch(cause => setError(cause instanceof Error ? cause.message : "Could not refresh the slice."))
          .finally(() => setBusy(false)); }}>Refresh slice metadata</Button>}
    </div>
    {selected && <LayerPreview key={orgId + selected.id} file={selected} plateIndex={slicePlate}
      onPlateChange={index => onChange({ slicePlate: index, minutes: null, grams: null })} />}
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="text-xs">Minutes
        <Input type="number" min={1} max={525600} value={plan.minutes ?? ""} placeholder={info?.printTimeSeconds ? String(Math.ceil(info.printTimeSeconds / 60)) : "Unknown"}
          onChange={event => onChange({ minutes: number(event.target.value, 525600, 1) })} />
      </label>
      <label className="text-xs">Filament grams
        <Input type="number" min={0} max={10000000} step="any" value={plan.grams ?? ""} placeholder={info?.filamentGrams?.toFixed(1) ?? "Unknown"}
          onChange={event => onChange({ grams: number(event.target.value, 10000000) })} />
      </label>
      <label className="text-xs">Price per kg
        <Input type="number" min={0} max={10000000} step="any" value={plan.costPerKg ?? ""}
          onChange={event => onChange({ costPerKg: number(event.target.value, 10000000) })} />
      </label>
    </div>
    <p className="text-xs text-muted-foreground">
      {minutes == null ? "Time unknown" : `${minutes} min`} · {grams == null ? "Material unknown" : `${grams.toFixed(1)} g`} · {cost == null ? "Cost unknown" : `${money(cost)}`}
      {info?.slicerName && ` · File reports ${info.slicerName}`}
    </p>
    {differences.length > 0 && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">Changed from the last successful run: {differences.join(", ")}.</p>}
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </section>;
}
