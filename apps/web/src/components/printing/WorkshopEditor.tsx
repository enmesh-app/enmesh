import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { WorkshopPrinter, WorkshopProfile } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { api } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { modes } from "./workshop-status.js";

const fields = {
  nickname: "Nickname", location: "Location", project: "Project", firmware: "Firmware",
  nozzle: "Installed nozzle", enclosure: "Enclosure", material: "Loaded material", notes: "Notes",
};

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
          </>}
          <label>Group<Input defaultValue={single?.profile.group ?? ""} maxLength={80}
            onChange={e => setPatch({ ...patch, group: e.target.value })} /></label>
          <label>Labels, comma separated<Input defaultValue={single?.profile.labels?.join(", ") ?? ""}
            onChange={e => setLabels(e.target.value)} /></label>
        </div>
        {edit.isError && <p role="alert" className="text-destructive">{edit.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={edit.isPending} onClick={close}>Cancel</Button>
          <Button type="submit" disabled={edit.isPending || (!Object.keys(patch).length && labels === undefined)}>Save details</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
