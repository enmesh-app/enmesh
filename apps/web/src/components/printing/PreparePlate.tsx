import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import {
  isGcodeFile, isSliceSource, plateChoices, plateEvidence, plateSetup, layoutMatch, layoutWarnings,
  type PlateBoard, type PlatePlan, type PlateRecord, type SlicerId, type WorkshopPrinter,
} from "@enmesh/shared";
import { api, type FileEntryDto, type FilamentDto, type PlateFilamentDto, type QueueItemDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { PlateLayoutEditor } from "./PlateLayoutEditor.js";
import { PlateMatch } from "./PlateMatch.js";
import { PlateSlice } from "./PlateSlice.js";
import { queueItemName } from "./checklist.js";

type Props = {
  orgId: string; studio: string | null; defaultSlicer: SlicerId; queue: QueueItemDto[]; item: QueueItemDto;
  initial?: PlateRecord; board: PlateBoard; printers: WorkshopPrinter[]; close: () => void;
};

function localTime(date: string | null) {
  if (!date) return "";
  const d = new Date(date);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function basePlan(file: FileEntryDto, index: number, item: QueueItemDto, mapped: PlateFilamentDto[], slicer: SlicerId): PlatePlan {
  const ordinal = plateChoices(file).findIndex(p => p.index === index);
  const meta = file.extractedMetaJson.plates?.find(p => p.index === index);
  const info = file.extractedMetaJson.gcode?.plates[ordinal];
  const sliced = isGcodeFile(file);
  const slots = mapped.filter(m => m.plateIndex === index).map(m => ({ slot: m.slotIndex, filamentId: m.filamentId }));
  const seconds = info?.printTimeSeconds ?? meta?.printTimeSeconds;
  return {
    sourceId: file.id, sourceSha256: file.sha256, plateIndex: index, printerId: null, layout: null,
    sliceId: sliced ? file.id : null, sliceSha256: sliced ? file.sha256 : null, slicePlate: sliced ? ordinal : null,
    slots: slots.length || !item.filamentId ? slots : [{ slot: 0, filamentId: item.filamentId }],
    grams: info?.filamentGrams ?? meta?.filamentGrams ?? null, minutes: seconds ? Math.ceil(seconds / 60) : null,
    costPerKg: null, material: info?.material ?? item.filamentMaterial ?? "", nozzle: "", printerProfile: info?.profile ?? "",
    process: "", slicer, hold: false, startAfter: null, startBefore: null, prerequisite: null,
  };
}

export function PreparePlate(props: Props) {
  const { item, orgId, initial, close, board } = props;
  const [sourceId, setSource] = useState(initial?.plan.sourceId);
  const [index, setIndex] = useState(initial?.plan.plateIndex);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const catalog = useQuery({
    queryKey: ["plate-files", orgId, item.id], refetchOnMount: "always",
    queryFn: async () => {
      if (item.modelSetId) {
        const { files, gcodeRevisions } = await api.getModelSet(item.modelSetId);
        return { files, versions: new Map(gcodeRevisions.map(r => [r.fileEntryId, r.version])) };
      }
      const file = item.fileEntryId ? (await api.getFile(item.fileEntryId)).entry : null;
      return { files: file ? [file] : [], versions: new Map<string, number>() };
    },
  });
  const sources = catalog.data?.files.filter(f => isSliceSource(f) || isGcodeFile(f)) ?? [];
  const file = sources.find(f => f.id === sourceId) ?? (!sourceId && sources.length === 1 ? sources[0] : undefined);
  const plates = file ? plateChoices(file) : [];
  const named = item.build ? plates.filter(p => p.name === item.build!.plate) : [];
  const plate = index !== undefined ? plates.find(p => p.index === index)
    : plates.length === 1 ? plates[0] : named.length === 1 ? named[0] : undefined;
  const record = board.items.find(row => row.queueId === item.id && row.plan.sourceId === file?.id && row.plan.plateIndex === plate?.index);
  const stock = useQuery({ queryKey: ["filaments", orgId], queryFn: api.listFilaments, refetchOnMount: "always" });
  const mapping = useQuery({ queryKey: ["plate-filaments", orgId, file?.id], enabled: !!file,
    queryFn: () => api.listPlateFilaments(file!.id) });
  const leave = () => { if (!saving) dirty ? setDiscard(true) : close(); };
  return <Dialog open onOpenChange={open => { if (!open) leave(); }}>
    <DialogContent className="flex max-h-[94dvh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
      <div className="shrink-0 border-b border-border px-4 py-3 pr-10 sm:px-6">
        <DialogTitle>Prepare a plate</DialogTitle>
        <DialogDescription className="truncate">{item.build ? item.build.name + " · " + item.build.plate : queueItemName(item)} · {item.quantity} planned</DialogDescription>
      </div>
      {discard && <div className="flex flex-wrap items-center gap-2 border-b border-border p-3 text-sm">
        <span>Discard unsaved changes?</span>
        <Button size="sm" variant="outline" onClick={() => setDiscard(false)}>Keep editing</Button>
        <Button size="sm" variant="danger" onClick={close}>Discard changes</Button>
      </div>}
      <div className="min-h-0 overflow-y-auto px-4 pb-4 sm:px-6">
        {(catalog.isError || stock.isError || mapping.isError) && <p role="alert">Could not load the current source or stock. Reopen the plan to retry.</p>}
        {catalog.isPending && <p role="status">Loading files…</p>}
        {catalog.data && !sources.length && <p>No printable files here. Check the source in your catalog.</p>}
        {sourceId && !file && catalog.data && <p role="alert">This version is unavailable. Choose a current source or remove the old plan.</p>}
        <div className="grid min-w-0 gap-2 pt-4 text-sm sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {sources.length > 0 && <div className="min-w-0">
            <PrintSelect label="Source version" value={file?.id ?? ""} disabled={dirty || saving}
              options={sources.map(f => ({value: f.id, label: [f.filename, catalog.data?.versions.has(f.id) ? "v" + catalog.data.versions.get(f.id) : "", f.sha256?.slice(0, 8)].filter(Boolean).join(" · ")}))}
              onChange={id => { setSource(id); setIndex(undefined); }} />
          </div>}
          {plates.length > 0 && <PrintSelect label="Project plate" disabled={dirty || saving} value={plate ? String(plate.index) : ""}
            options={plates.map(p => ({ value: String(p.index), label: p.name }))} onChange={v => setIndex(Number(v))} />}
        </div>
        {file && !plate && <p className="mt-3 text-sm">Select the project plate to prepare. Each plate keeps its own settings.</p>}
        {file && plate && stock.data && mapping.data && !catalog.isError &&
          <PlateEditor key={file.id + ":" + plate.index} {...props} file={file} files={catalog.data!.files}
            plateIndex={plate.index} stock={stock.data.items} mapped={mapping.data.items} record={record}
            markDirty={() => setDirty(true)} setSaving={setSaving} />}
      </div>
    </DialogContent>
  </Dialog>;
}

type EditorProps = Props & { file: FileEntryDto; files: FileEntryDto[]; plateIndex: number; stock: FilamentDto[];
  mapped: PlateFilamentDto[]; record?: PlateRecord; markDirty: () => void; setSaving: (busy: boolean) => void };

function PlateEditor({ file, files, plateIndex, stock, mapped, record, item, orgId, studio, defaultSlicer, board, queue,
  printers, markDirty, setSaving, close }: EditorProps) {
  const client = useQueryClient();
  // Pin the version the maker actually saw. A background refresh must not
  // advance it or silently replace an unsaved edit.
  const [original] = useState(record);
  const [draft, setDraft] = useState(() => original?.plan ?? basePlan(file, plateIndex, item, mapped, defaultSlicer));
  const [returned, setReturned] = useState<FileEntryDto>();
  const [name, setName] = useState("");
  const [tab, setTab] = useState("Setup");
  const [working, setWorking] = useState(false);
  const [matched, setMatched] = useState(false);
  const [ack, setAck] = useState(false);
  const [presetMessage, setPresetMessage] = useState("");
  const local = files.find(f => f.id === draft.sliceId) ?? (returned?.id === draft.sliceId ? returned : undefined);
  const external = useQuery({ queryKey: ["returned-slice", orgId, draft.sliceId], enabled: !!draft.sliceId && !local,
    queryFn: async () => (await api.getFile(draft.sliceId!)).entry, retry: false });
  const slice = local ?? external.data ?? null;
  const machine = printers.find(p => p.id === draft.printerId);
  const bed = machine?.profile.bed ?? null;
  const history = useQuery({ queryKey: ["last-plate", orgId, file.id, plateIndex], queryFn: () => api.lastPlate(file.id, plateIndex) });
  const last = history.data?.last ?? null;
  const sourceChanged = draft.sourceSha256 !== file.sha256;
  const sliceChanged = !!draft.sliceId && (draft.sliceSha256 !== slice?.sha256 || external.isError);
  const changed = (original?.version ?? null) !== (record?.version ?? null);
  const evidence = plateEvidence(draft, item, printers, stock);
  const profileWarnings = draft.layout ? layoutWarnings(draft.layout, bed) : [];
  const ackKey = JSON.stringify(evidence);
  const [confirmedAt, setConfirmedAt] = useState("");
  const update = (patch: Partial<PlatePlan>) => {
    setDraft(current => ({ ...current, ...patch }));
    markDirty(); setAck(false); setMatched(false);
  };
  const invalidate = () => Promise.all(["plate-plans", "filaments"].map(key => client.invalidateQueries({ queryKey: [key, orgId] })));
  const preset = useMutation({
    mutationFn: (remove: boolean) => api.platePreset(name.trim(), remove ? null : plateSetup(draft)),
    onSuccess: async (_, remove) => { await invalidate(); setPresetMessage(remove ? "Preset removed." : "Preset saved."); },
  });
  const save = useMutation({
    mutationFn: (review: boolean) => {
      setSaving(true);
      const plates = slice?.extractedMetaJson.gcode?.plates;
      const info = draft.slicePlate !== null ? plates?.[draft.slicePlate] : plates?.length === 1 ? plates[0] : undefined;
      const plan = { ...draft, grams: draft.grams ?? info?.filamentGrams ?? null,
        minutes: draft.minutes ?? (info?.printTimeSeconds ? Math.ceil(info.printTimeSeconds / 60) : null) };
      return api.savePlate(item.id, original?.version ?? null, plan, review ? evidence : null,
        review && draft.layout && matched ? layoutMatch(draft) : undefined);
    },
    onSuccess: async () => { await invalidate(); close(); },
    onSettled: () => setSaving(false),
  });
  const chooseSlice = (f: FileEntryDto | null) => {
    setReturned(f ?? undefined);
    update({ sliceId: f?.id ?? null, sliceSha256: f?.sha256 ?? null, minutes: null, grams: null,
      slicePlate: f?.id === file.id ? plateChoices(file).findIndex(p => p.index === plateIndex)
        : f && plateChoices(f).length === 1 ? 0 : null });
  };
  const setupExists = board.presets.some(p => p.name === name.trim());
  const missingSlot = draft.slots.some(s => !evidence.spools.some(f => f.id === s.filamentId && !f.spoolmanMissing));
  const tabs = ["Setup", ...(isGcodeFile(file) ? [] : ["Layout"]), "Slice", "Timing"];
  const gcode = slice?.extractedMetaJson.gcode;
  const canReview = !!machine && !["repair", "stored", "off"].includes(machine.profile.mode ?? "") &&
    !!file.sha256 && !!slice?.sha256 && !missingSlot && !profileWarnings.length && gcode?.sha256 === slice.sha256 &&
    (draft.slicePlate === null ? gcode.plates.length === 1 : !!gcode.plates[draft.slicePlate]);
  return <div className="mt-4 min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
    {record && <p className="rounded-lg bg-muted p-2 text-xs" role="status">{record.reasons.join(" ") || (record.reviewed ? "Previously reviewed" : "Saved draft")}</p>}
    {changed && <p role="alert">Someone changed this plan. Reopen the plate before saving.</p>}
    {sourceChanged && <div role="alert">This file changed. Review the new version and redo its layout and slice.
      <Button size="sm" variant="outline" onClick={() => update(basePlan(file, plateIndex, item, mapped, defaultSlicer))}>Use current version</Button></div>}
    {sliceChanged && !external.isFetching && <div role="alert">The returned slice changed or is unavailable.
      <Button size="sm" variant="outline" onClick={() => chooseSlice(null)}>Clear slice</Button></div>}
    {history.isError && <p role="alert">Previous results unavailable. Check the setup manually.</p>}
    <div className="sticky top-0 z-10 bg-card py-1">
      <div className="grid grid-flow-col auto-cols-fr gap-1 rounded-lg bg-muted p-1" aria-label="Plate preparation">
      {tabs.map(label => <Button variant={tab === label ? "outline" : "ghost"} size="sm" key={label} aria-pressed={tab === label}
        disabled={working && label === "Layout"} className="min-w-0 px-1" onClick={() => setTab(label)}>{label}</Button>)}
      </div>
    </div>
    {tab === "Setup" && <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-auto sm:max-w-xs">
          <PrintSelect label="Reuse a setup" value="" options={[
            ...board.presets.map((p,i) => ({ value: "preset"+i, label: p.name })),
            ...board.items.filter(r => r.id !== original?.id).map(r => ({ value: r.id, label: [r.filename,r.plateName,r.plan.process].filter(Boolean).join(" · ") })),
          ]} disabled={!board.presets.length && !board.items.some(r => r.id !== original?.id)}
            onChange={v => {
              const choice = v.startsWith("preset") ? board.presets[Number(v.slice(6))] : null;
              const values = choice?.setup ?? board.items.find(r => r.id === v)?.plan;
              if (values) { update(plateSetup(values)); setName(choice?.name ?? ""); }
            }} />
        </div>
        {last?.plan && <Button size="sm" variant="outline" onClick={() => update(plateSetup(last.plan!))}>Repeat last setup</Button>}
        <details className="w-full text-xs"><summary className="cursor-pointer font-medium text-primary">Manage presets</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input className="min-w-32 flex-1" aria-label="Preset name" value={name} maxLength={120} placeholder="Name this setup" onChange={e => { setName(e.target.value); setPresetMessage(""); }} />
            <Button size="sm" variant="outline" disabled={!name.trim() || preset.isPending} onClick={() => preset.mutate(false)}>{setupExists ? "Replace preset" : "Save preset"}</Button>
            {setupExists && <Button size="sm" variant="ghost" disabled={preset.isPending} onClick={() => preset.mutate(true)}>Delete preset</Button>}
          </div>
          <p role="status">{preset.error?.message ?? presetMessage}</p>
        </details>
      </div>
      <PlateMatch file={file} slice={slice} plan={draft} printers={printers} filaments={stock} last={last}
        queueId={item.id} copies={Math.max(1, item.quantity - item.completedCount)} onChange={update} />
    </>}
    {tab === "Layout" && <PlateLayoutEditor file={file} plan={draft} bed={bed}
      onChange={patch => update({ ...patch, sliceId: null, sliceSha256: null, slicePlate: null, minutes: null, grams: null })} />}
    {tab === "Slice" && draft.layout && <p className="rounded-md border border-border p-3 text-xs">
      You edited the layout. Use the separate STL from Layout to slice those edits. The source link opens the original.
    </p>}
    {working && tab !== "Slice" && <p role="status">Slice is busy. You can keep editing the setup and timing.</p>}
    <PlateSlice active={tab === "Slice"} onWorking={setWorking} orgId={orgId} studio={studio} file={file} slice={slice} files={files}
      modelSetId={draft.layout || isGcodeFile(file) ? null : item.modelSetId ?? item.build?.modelSetId ?? null}
      plan={draft} last={last} onChange={update} onSlice={chooseSlice} />
    {tab === "Timing" && <div className="space-y-3">
      <p>{item.quantity} planned · A start window only affects estimates. It cannot start the printer.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["startAfter", "startBefore"] as const).map(field => <label key={field}>{field === "startAfter" ? "Earliest start" : "Start by"}
          <Input type="datetime-local" value={localTime(draft[field])} onChange={e => update({
            [field]: e.target.value ? new Date(e.target.value).toISOString() : null,
          })} /></label>)}
      </div>
      <PrintSelect label="Prerequisite" value={draft.prerequisite ?? "none"} onChange={v => update({ prerequisite: v === "none" ? null : v })}
        options={[{ value: "none", label: "No prerequisite" }, ...queue.filter(q => q.id !== item.id).map(q => ({
          value: q.id, label: queueItemName(q) + " · " + q.status + " · " + q.id.slice(0, 8),
        }))]} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={draft.hold} onChange={e => update({ hold: e.target.checked })} />Hold this plan</label>
    </div>}
    <div className="space-y-3 border-t border-border pt-3">
      {profileWarnings.length > 0 && <p role="alert">{profileWarnings.join(" ")}</p>}
      {missingSlot && <p role="alert">Choose a replacement spool in Setup or remove its slot.</p>}
      <p className="text-xs text-muted-foreground">{[machine?.profile.nickname || machine?.name || "No printer", draft.nozzle, draft.material,
        slice?.filename ?? "No slice", draft.minutes && draft.minutes + " min"].filter(Boolean).join(" · ")}</p>
      {canReview && draft.layout && <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} />
        I verified that this G-code matches my edited layout ({draft.layout.items.length} {draft.layout.items.length === 1 ? "part" : "parts"}).
      </label>}
      {canReview ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ack && confirmedAt === ackKey}
        onChange={e => { setAck(e.target.checked); setConfirmedAt(ackKey); }} />
        I checked this slice, setup and loaded material. I reviewed the warnings and unknowns.</label>
        : <p className="text-xs">Save a draft now. To finish review, choose a printer and check the indexed G-code in Slice.</p>}
      {save.error && <p role="alert" className="text-destructive">{save.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={working || changed || sourceChanged || sliceChanged || save.isPending} onClick={() => save.mutate(false)}>Save draft</Button>
        <Button size="sm" disabled={working || changed || sourceChanged || sliceChanged || !canReview || (!!draft.layout && !matched) || !ack || confirmedAt !== ackKey || save.isPending}
          onClick={() => save.mutate(true)}>Save review</Button>
      </div>
    </div>
  </div>;
}
