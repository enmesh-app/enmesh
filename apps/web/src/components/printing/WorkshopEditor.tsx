import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { WorkshopPrinter, WorkshopProfile } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { api } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { modes } from "./workshop-status.js";

const fields = {
  nickname: "Nickname", location: "Location", project: "Project", firmware: "Firmware",
  nozzle: "Installed nozzle", hotend: "Installed hotend", printerProfile: "Slicer printer profile",
  enclosure: "Enclosure", material: "Loaded material", notes: "Notes",
};
const fileFormats = ["stl", "3mf", "gcode", "bgcode", "step", "obj"] as const;

export function WorkshopEditor({ orgId, selected, close }: {
  orgId: string; selected: WorkshopPrinter[]; close: () => void;
}) {
  const client = useQueryClient();
  const single = selected.length === 1 ? selected[0] : undefined;
  const [patch, setPatch] = useState<WorkshopProfile>({});
  const [labels, setLabels] = useState<string>();
  const edit = useMutation({
    mutationFn: () => api.editPrinters({
      ids: selected.map(p => p.id),
      patch: { ...patch, ...(labels !== undefined
        ? { labels: [...new Set(labels.split(",").map(v => v.trim()).filter(Boolean))] } : {}) },
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["workshop", orgId] });
      close();
    },
  });
  return <Dialog open onOpenChange={v => { if (!v && !edit.isPending) close(); }}>
    <DialogContent className="max-h-[90dvh] space-y-3 overflow-auto p-5">
      <DialogTitle className="pr-10 [overflow-wrap:anywhere]">{single ? "Edit " + (single.profile.nickname || single.name) : "Organize " + selected.length + " printers"}</DialogTitle>
      <DialogDescription>{single ? "Keep hardware and project notes with this printer. These details never change machine settings."
        : "Only fields you edit will replace existing values. Leave a field untouched to keep each printer’s value."}</DialogDescription>
      <form className="grid gap-4 text-sm" onSubmit={e => { e.preventDefault(); edit.mutate(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          {single && <>
            <div className="grid gap-1">Workshop mode
              <PrintSelect label="Workshop mode" value={patch.mode ?? single.profile.mode ?? "normal"}
                onChange={value => setPatch({ ...patch, mode: value as WorkshopProfile["mode"] })}
                options={Object.entries(modes).map(([value, label]) => ({ value, label }))} />
            </div>
            {Object.entries(fields).map(([key, label]) => <label className={key === "notes" ? "sm:col-span-2" : ""} key={key}>{label}
              <Input defaultValue={single.profile[key as keyof typeof fields] ?? ""} maxLength={key === "notes" ? 500 : 80}
                onChange={e => setPatch({ ...patch, [key]: e.target.value })} />
            </label>)}
            <fieldset className="grid grid-cols-3 gap-2 sm:col-span-2">
              <legend>Bed size in mm</legend>
              {(["x", "y", "z"] as const).map(axis => <label key={axis}>{axis.toUpperCase()}
                <Input type="number" min={1} max={10000} step="any" defaultValue={single.profile.bed?.[axis] ?? ""}
                  onChange={event => {
                    const text = event.target.value;
                    const bed = { x: single.profile.bed?.x ?? 0, y: single.profile.bed?.y ?? 0, z: single.profile.bed?.z ?? 0,
                      ...patch.bed, [axis]: text ? Number(text) : 0 };
                    setPatch({ ...patch, bed });
                  }} />
              </label>)}
            </fieldset>
            <fieldset className="sm:col-span-2">
              <legend>Supported file formats</legend>
              <div className="flex flex-wrap gap-3">{fileFormats.map(format => <label key={format} className="flex items-center gap-1">
                <input type="checkbox" checked={(patch.formats ?? single.profile.formats ?? []).includes(format)}
                  onChange={event => {
                    const formats = patch.formats ?? single.profile.formats ?? [];
                    setPatch({ ...patch, formats: event.target.checked
                      ? [...formats, format] : formats.filter(value => value !== format) });
                  }} />{format.toUpperCase()}
              </label>)}</div>
            </fieldset>
          </>}
          <label>Group<Input defaultValue={single?.profile.group ?? ""} maxLength={80}
            onChange={e => setPatch({ ...patch, group: e.target.value })} /></label>
          <label>Labels, comma separated<Input defaultValue={single?.profile.labels?.join(", ") ?? ""}
            onChange={e => setLabels(e.target.value)} /></label>
        </div>
        {edit.isError && <p role="alert" className="text-destructive">{edit.error.message}</p>}
        {patch.bed && [patch.bed.x, patch.bed.y, patch.bed.z].some(value => !Number.isFinite(value) || value <= 0 || value > 10000) &&
          <p role="alert">Enter all three bed sizes in millimeters.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={edit.isPending} onClick={close}>Cancel</Button>
          <Button type="submit" disabled={edit.isPending ||
            Boolean(patch.bed && [patch.bed.x, patch.bed.y, patch.bed.z].some(value => !Number.isFinite(value) || value <= 0 || value > 10000)) ||
            (!Object.keys(patch).length && labels === undefined)}>Save details</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
