import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import type { PrinterDirectory, PrinterStatus, PrinterSummary } from "@enmesh/shared";
import { Plus, Printer, Unplug } from "lucide-react";
import { api } from "../../lib/api.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";

const labels: Record<PrinterStatus["state"], string> = {
  ready: "Ready", idle: "Idle", printing: "Printing", paused: "Paused", complete: "Complete", cancelled: "Cancelled",
  error: "Printer error", starting: "Starting", offline: "Offline", blocked: "Address blocked",
  unauthorized: "Key required or rejected", unavailable: "Status unavailable", key_unreadable: "Saved key unreadable",
};

function PrinterCard({ orgId, printer, onRemove }: {
  orgId: string; printer: PrinterSummary; onRemove?: () => void;
}) {
  const status = useQuery({
    queryKey: ["printer-status", orgId, printer.id],
    queryFn: ({ signal }) => api.printerStatus(printer.id, signal),
    refetchInterval: 15_000,
    retry: false,
    gcTime: 0,
  });
  const reading = status.isError ? undefined : status.data;
  const state = reading?.state ?? "unavailable";
  const tone = state === "printing" ? "accent" : state === "paused" ? "warning"
    : state === "idle" || state === "complete" ? "success" : "neutral";
  const percent = reading?.progress == null ? null : Math.round(reading.progress * 100);
  return (
    <article className="min-w-0 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Printer className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h3 className="min-w-20 flex-1 truncate text-sm font-medium" title={printer.name}>{printer.name}</h3>
        <Badge tone={tone}>{status.isPending ? "Connecting…" : labels[state]}</Badge>
        {onRemove && <Button size="icon" variant="ghost" aria-label={`Disconnect ${printer.name}`} onClick={onRemove}>
          <Unplug className="size-4" aria-hidden="true" />
        </Button>}
      </div>
      {reading?.filename && <p className="mt-2 truncate text-xs text-muted-foreground" title={reading.filename}>{reading.filename}</p>}
      {percent !== null && <div className="mt-2 flex items-center gap-3">
        <div role="progressbar" aria-label={`${printer.name} print progress`} aria-valuenow={percent}
          className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: percent + "%" }} />
        </div>
        <span className="font-mono text-xs tabular-nums">{percent}%</span>
      </div>}
    </article>
  );
}

function ConnectPrinter({ orgId, setup, onClose }: {
  orgId: string; setup: NonNullable<PrinterDirectory["setup"]>; onClose: () => void;
}) {
  const client = useQueryClient();
  const [origin, setOrigin] = useState(setup.availableOrigins[0] ?? "");
  const [name, setName] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const add = useMutation({
    mutationFn: () => api.addPrinter({
      name, kind: "moonraker", origin, apiKey: keyInput.current?.value.trim() || undefined,
    }),
    gcTime: 0,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["printers", orgId] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !add.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] min-w-0 overflow-y-auto">
        <DialogTitle>Connect Moonraker</DialogTitle>
        <DialogDescription>Everyone in this workspace can see printer status and the active filename. Hub cannot start or stop a print here.</DialogDescription>
        {!origin ? <div className="min-w-0 space-y-2 break-words text-sm">
          <p>No unused addresses are available. Ask your server administrator to add this workspace and the printer address to <code className="break-all">ENMESH_PRINTER_ORIGINS</code>.</p>
          <p className="break-all font-mono text-xs text-muted-foreground">Workspace ID · {orgId}</p>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </div> : <form className="grid min-w-0 gap-4 text-sm" onSubmit={event => {
          event.preventDefault();
          add.mutate();
        }}>
          <label className="grid gap-1.5">Printer name
            <Input value={name} required maxLength={80} onChange={event => setName(event.target.value)} placeholder="Workshop printer" />
          </label>
          <div className="grid min-w-0 gap-1.5">Printer address
            <PrintSelect label="Printer address" value={origin} onChange={setOrigin}
              options={setup.availableOrigins.map(value => ({ value, label: value }))} />
          </div>
          <label className="grid gap-1.5">Moonraker API key (optional)
            <Input ref={keyInput} key={origin} name="key" type="password" autoComplete="new-password" maxLength={512} disabled={!setup.storageReady} />
          </label>
          {!setup.storageReady && <p className="text-xs text-muted-foreground">Set a private BETTER_AUTH_SECRET on the Hub server to store a key.</p>}
          {origin.startsWith("http:") && <p className="text-xs text-amber-500">HTTP sends the key in plain text. Use HTTPS or a trusted private network.</p>}
          {add.error && <p role="alert" className="text-xs text-destructive">{add.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={add.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={add.isPending || !name.trim()}>Connect printer</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  );
}

export function PrinterFleet({ orgId }: { orgId: string }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PrinterSummary | null>(null);
  const directory = useQuery({ queryKey: ["printers", orgId], queryFn: api.listPrinters });
  const remove = useMutation({
    mutationFn: api.removePrinter,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["printers", orgId] });
      setRemoving(null);
    },
  });
  if (directory.isError) return <p role="status" className="pt-3 text-xs text-muted-foreground">Printer status unavailable. You can still use the queue.</p>;
  if (!directory.data) return null;
  const { items, setup } = directory.data;
  if (!items.length && !setup) return null;
  return (
    <section aria-label="Printer status" className="space-y-2 border-b border-border py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Printer status <span className="ml-1 text-xs text-muted-foreground">
          {items.length ? "Read only · Updates every 15 seconds" : "Optional"}
        </span></h2>
        {setup && <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden="true" /> Connect printer
        </Button>}
      </div>
      {!!items.length && <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {items.map(printer => <PrinterCard key={printer.id} printer={printer} orgId={orgId}
          onRemove={setup ? () => { remove.reset(); setRemoving(printer); } : undefined} />)}
      </div>}
      {setup && adding && <ConnectPrinter orgId={orgId} setup={setup} onClose={() => setAdding(false)} />}
      {removing && <RemovePrintRecord title={`Disconnect ${removing.name}?`}
        description="Hub removes the connection and saved key. The printer and queue stay unchanged."
        pending={remove.isPending} error={remove.error?.message}
        onClose={() => setRemoving(null)} onRemove={() => remove.mutate(removing.id)} />}
    </section>
  );
}
