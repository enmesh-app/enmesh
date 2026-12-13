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
  const target = printers.find(printer => printer.id === (resolving ? item.dispatchPrinterId : selected));
  const action = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (decision: "start" | ResolveDispatch["outcome"]) => {
      const version = item.dispatchVersion;
      if (decision !== "start") return api.resolveDispatch(item.id, { version, outcome: decision });
      if (!target || !item.dispatchSha256) throw new Error("Choose an available printer and file.");
      return api.dispatchPrint(target.id, {
        queueItemId: item.id, sha256: item.dispatchSha256, version, confirmStart: true,
      });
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
        <DialogTitle>{resolving ? "Did the print start?" : "Start a physical print?"}</DialogTitle>
        <DialogDescription>{resolving
          ? "Inspect the printer first. Your answer only updates the queue. Hub sends no command."
          : "Make sure that the build plate is clear and the file matches the printer and material. The printer can move and heat up immediately."}
        </DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-3 px-5 py-4 text-sm">
        <p className="break-all font-medium">{queueItemName(item)}</p>
        {!resolving && <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 · {item.dispatchSha256}</p>}
        {resolving ? <p className="break-words">{item.dispatchPrinterName}</p> :
          <PrintSelect label="Choose a printer" value={selected} onChange={setSelected} disabled={locked}
            options={printers.map(p => ({ value: p.id, label: p.name + " · " + p.dispatchOrigin }))} />}
        {target && <p className="break-all text-xs text-muted-foreground">
          {target.kind === "prusalink" ? "PrusaLink" : "Moonraker"} · {target.dispatchOrigin}
        </p>}
      </div>
      {action.error && <p role="alert" className="px-5 pb-4 text-sm text-destructive">{action.error.message} Close this dialog and inspect the queue.</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">
        <Button autoFocus variant="outline" disabled={action.isPending} onClick={onClose}>{action.isError ? "Close" : "Cancel"}</Button>
        {resolving ? <>
          <Button variant="outline" disabled={locked} onClick={() => action.mutate("not_started")}>Did not start</Button>
          <Button disabled={locked} onClick={() => action.mutate("started")}>Print started</Button>
        </> : <Button disabled={locked || !target} onClick={() => action.mutate("start")}>
          {action.isPending ? "Sending…" : "Start print"}
        </Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
