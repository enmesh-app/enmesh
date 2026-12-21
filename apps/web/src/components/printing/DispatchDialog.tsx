import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PrinterSummary, ResolveDispatch } from "@enmesh/shared";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@enmesh/ui";
import { api, type QueueItemDto } from "../../lib/api.js";
import { PrintSelect } from "./PrintControls.js";
import { queueItemName } from "./checklist.js";

export function isUnresolved(item: QueueItemDto) {
  return item.dispatchState === "sending" || item.dispatchState === "unknown";
}

export function DispatchDetails({ item, canResolve, onResolve }: {
  item: QueueItemDto; canResolve: boolean; onResolve: () => void;
}) {
  if (!item.dispatchState) return null;
  const pending = item.dispatchState === "sending" && !item.dispatchRecoverable;
  const label = item.dispatchState === "started" ? "Started" : pending ? "Sending…" : "Start unconfirmed";
  return <div className="space-y-1 break-words text-xs text-muted-foreground">
    <p>{item.dispatchPrinterName} · {label}</p>
    {isUnresolved(item) && !pending && (canResolve
      ? <Button variant="outline" size="sm" onClick={onResolve}>Resolve request</Button>
      : <p>Ask a workspace administrator to inspect the printer.</p>)}
  </div>;
}

export function DispatchDialog({ item, orgId, printers, onClose }: {
  item: QueueItemDto; orgId: string; printers: PrinterSummary[]; onClose: () => void;
}) {
  const client = useQueryClient();
  const resolving = isUnresolved(item);
  const [selected, setSelected] = useState(printers.length === 1 ? printers[0]!.id : "");
  const [mode, setMode] = useState<"upload" | "start">("upload");
  const [readyVersion, setReadyVersion] = useState<string>();
  const target = printers.find(printer => printer.id === (resolving ? item.dispatchPrinterId : selected));
  const inspection = useMutation({
    mutationFn: (printerId: string) => api.checkPrinter(printerId), retry: false,
  });
  const check = inspection.data;
  const active = check?.status.state === "printing" || check?.status.state === "paused";
  const bedReady = !!readyVersion && readyVersion === target?.control?.version;
  const action = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (decision: "upload" | "start" | ResolveDispatch["outcome"]) => {
      const version = item.dispatchVersion;
      if (decision !== "start" && decision !== "upload") {
        return api.resolveDispatch(item.id, { version, outcome: decision, checkedAt: check?.checkedAt });
      }
      if (!target || !item.dispatchSha256) throw new Error("Choose an available printer and file.");
      const input = { queueItemId: item.id, sha256: item.dispatchSha256, version,
        printerVersion: target.control!.version };
      if (decision === "upload") return api.dispatchPrint(target.id, { ...input, confirmStart: false, confirmUpload: true });
      return api.dispatchPrint(target.id, { ...input, confirmStart: true, bedReady: true });
    },
    onSettled: async (_, error) => {
      await Promise.all(["print-queue", "printer-status"].map(key => client.invalidateQueries({ queryKey: [key, orgId] })));
      if (!error) onClose();
    },
  });
  const locked = action.isPending || action.isError;
  return <Dialog open onOpenChange={open => { if (!open && !action.isPending) onClose(); }}>
    <DialogContent className="max-h-[90vh] min-w-0 overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{resolving ? "Did the print start?" : "Send a file to this printer"}</DialogTitle>
        <DialogDescription>{resolving
          ? "Inspect the printer first. Hub checks its current state before updating the queue."
          : "Choose upload only or upload and start. Check the file, printer and material first."}
        </DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-3 px-5 py-4 text-sm">
        <p className="break-all font-medium">{queueItemName(item)}</p>
        {!resolving && <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 · {item.dispatchSha256}</p>}
        {resolving ? <div className="space-y-2">
          <p className="break-words">{item.dispatchPrinterName}</p>
          <Button variant="outline" size="sm" disabled={locked || inspection.isPending || !item.dispatchPrinterId}
            onClick={() => item.dispatchPrinterId && inspection.mutate(item.dispatchPrinterId)}>Check current job</Button>
          {inspection.error && <p role="alert">{inspection.error.message}</p>}
          {check && <p className="break-all" role="status">{check.status.state}
            {check.status.jobId && " · Job " + check.status.jobId}{check.status.filename && " · " + check.status.filename}</p>}
          {active && <p>Confirm only if this is the job you sent. If you are unsure, leave the request open.</p>}
        </div> :
          <PrintSelect label="Choose a printer" value={selected} onChange={value => { setSelected(value); setMode("upload"); setReadyVersion(undefined); }} disabled={locked}
            options={printers.map(p => ({ value: p.id, label: p.name + " · " + p.dispatchOrigin }))} />}
        {target && <p className="break-all text-xs text-muted-foreground">
          {target.kind === "prusalink" ? "PrusaLink" : "Moonraker"} · {target.dispatchOrigin}
        </p>}
        {!resolving && target && <div className="space-y-2">
          <p className="text-xs">This action is for {target.name} and the file shown above.</p>
          <label className="flex items-center gap-2"><input type="radio" name="send-mode" checked={mode === "upload"}
            onChange={() => { setMode("upload"); setReadyVersion(undefined); }} />Upload file only</label>
          <label className="flex items-center gap-2"><input type="radio" name="send-mode" checked={mode === "start"}
            disabled={!target.control?.allowed.includes("start")} onChange={() => setMode("start")} />Upload and start print</label>
          {mode === "start" && <label className="flex items-center gap-2"><input type="checkbox" checked={bedReady}
            onChange={event => setReadyVersion(event.target.checked ? target.control?.version : undefined)} />I checked that the bed is clear and ready on {target.name}.</label>}
        </div>}
      </div>
      {action.error && <p role="alert" className="px-5 pb-4 text-sm text-destructive">{action.error.message} Close this dialog and inspect the queue.</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">
        <Button autoFocus variant="outline" disabled={action.isPending} onClick={onClose}>{action.isError ? "Close" : "Cancel"}</Button>
        {resolving ? <>
          <Button variant="outline" disabled={locked || !check || !["idle", "ready", "complete", "cancelled"].includes(check.status.state)}
            onClick={() => action.mutate("not_started")}>Stopped or did not start</Button>
          <Button disabled={locked || !active || !(check?.status.filename || check?.status.jobId)}
            onClick={() => action.mutate("started")}>Print started</Button>
        </> : <Button disabled={locked || !target || !target.control?.allowed.includes(mode) || (mode === "start" && !bedReady)}
          onClick={() => action.mutate(mode)}>
          {action.isPending ? "Sending…" : mode === "start" ? "Start print" : "Upload file"}
        </Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
