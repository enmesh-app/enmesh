import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { isInventoryKind, type PrinterDirectory, type PrinterStatus, type PrinterSummary } from "@enmesh/shared";
import { Plus, Printer, Unplug } from "lucide-react";
import { api } from "../../lib/api.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";

const labels: Record<PrinterStatus["state"], string> = {
  busy: "Busy", attention: "Needs attention", ready: "Ready", idle: "Idle", printing: "Printing", paused: "Paused", complete: "Complete", cancelled: "Cancelled",
  error: "Printer error", starting: "Starting", offline: "Offline", blocked: "Address blocked",
  unauthorized: "Key required or rejected", unavailable: "Status unavailable", key_unreadable: "Saved key unreadable",
};

const adapters = { moonraker: "Moonraker", prusalink: "PrusaLink", bambu: "Bambu LAN", spoolman: "Spoolman", filaman: "FilaMan" };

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
      <p className="text-xs text-muted-foreground">{adapters[printer.kind]} · {printer.dispatchOrigin ? "Direct printing enabled" : "Read only"}</p>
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

function ConnectPrinter({ orgId, setup, onClose, initialKind }: {
  initialKind: PrinterSummary["kind"];
  orgId: string; setup: NonNullable<PrinterDirectory["setup"]>; onClose: () => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState(initialKind);
  const inventory = isInventoryKind(kind);
  const filaman = kind === "filaman";
  const title = inventory ? "Connect " + adapters[kind] : "Connect printer";
  const [username, setUsername] = useState("");
  const [serial, setSerial] = useState("");
  const [selected, setSelected] = useState("");
  const origins = inventory ? setup.spoolmanOrigins : kind === "bambu" ? setup.bambuOrigins : setup.availableOrigins;
  const origin = origins.includes(selected) ? selected : origins[0] ?? "";
  const addressLabel = inventory ? adapters[kind] + " address" : "Printer address";
  const variable = inventory ? "ENMESH_SPOOLMAN_ORIGINS" : kind === "bambu" ? "ENMESH_BAMBU_ORIGINS" : "ENMESH_PRINTER_ORIGINS";
  const requiresKey = kind === "bambu" || (kind === "prusalink" && !!username);
  const [name, setName] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const test = useMutation({ mutationFn: api.testFilaMan, gcTime: 0 });
  const add = useMutation({
    mutationFn: () => api.addPrinter({
      name, kind, origin, apiKey: filaman ? undefined : keyInput.current?.value.trim() || undefined,
      username: kind === "prusalink" && username ? username : undefined,
      serial: kind === "bambu" ? serial : undefined,
    }),
    gcTime: 0,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["printers", orgId] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !add.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] min-w-0 space-y-4 overflow-y-auto p-5">
        <DialogTitle className="pr-10">{title}</DialogTitle>
        <DialogDescription>{inventory
          ? `Sync now copies active spools into this workspace. Hub never writes to ${adapters[kind]}.`
          : "Everyone in this workspace can see printer status and the active filename. Direct printing requires separate approval on the Hub server."}</DialogDescription>
        {filaman && <p className="rounded-lg bg-muted/60 p-3 text-sm">
          In FilaMan, open Admin → Plugins → Browse Plugins. Install and enable Spoolman API.
          If you use its IP filter, allow the Hub server.
        </p>}
        {!inventory && <div className="grid gap-1.5 text-sm">Adapter
          <PrintSelect label="Adapter" value={kind} disabled={add.isPending} onChange={value => {
            setKind(value as PrinterSummary["kind"]); setSelected(""); setUsername(""); setSerial(""); add.reset();
          }} options={Object.entries(adapters).filter(([value]) => !isInventoryKind(value)).map(([value, label]) => ({ value, label }))} />
        </div>}
        {!origin ? <div className="min-w-0 space-y-2 break-words text-sm">
          <p>No unused addresses are available. Ask your server administrator to add this workspace and the address to <code className="break-all">{variable}</code>.</p>
          <p className="break-all font-mono text-xs text-muted-foreground">Workspace ID · {orgId}</p>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </div> : <form className="grid min-w-0 gap-4 text-sm" onSubmit={event => {
          event.preventDefault();
          add.mutate();
        }}>
          <label className="grid gap-1.5">{inventory ? "Connection name" : "Printer name"}
            <Input value={name} required maxLength={80} onChange={event => setName(event.target.value)} placeholder={inventory ? "Workshop spools" : "Workshop printer"} />
          </label>
          <div className="grid min-w-0 gap-1.5">{addressLabel}
            <PrintSelect label={addressLabel} value={origin} onChange={value => {
              setSelected(value); test.reset(); add.reset();
            }} disabled={add.isPending || test.isPending}
              options={origins.map(value => ({ value, label: value }))} />
          </div>
          {kind === "prusalink" && <label className="grid gap-1.5">PrusaLink username
            <Input value={username} pattern="[a-zA-Z0-9._@\-]+" maxLength={80} placeholder="Leave blank for API key authentication"
              onChange={event => setUsername(event.target.value)} />
          </label>}
          {kind === "bambu" && <label className="grid gap-1.5">Printer serial number
            <Input required value={serial} pattern="[a-zA-Z0-9]{6,32}" onChange={event => setSerial(event.target.value.trim())} />
          </label>}
          {filaman ? <div className="grid gap-2">
            <Button type="button" variant="outline" disabled={add.isPending || test.isPending} onClick={() => test.mutate(origin)}>
              {test.isPending ? "Testing…" : "Test connection"}
            </Button>
            {test.variables === origin && test.isSuccess && <p role="status" className="text-sm text-primary">
              Connected to FilaMan · {test.data.active} active {test.data.active === 1 ? "spool" : "spools"}. Select Sync now after setup to import.
            </p>}
            {test.variables === origin && test.error && <p role="alert" className="text-sm text-destructive">{test.error.message}</p>}
          </div> : <>
            <label className="grid gap-1.5">{kind === "bambu" ? "LAN access code" :
              requiresKey ? "PrusaLink password" : adapters[kind] + " API key (optional)"}
              <Input ref={keyInput} key={kind + origin + requiresKey} name="key" required={requiresKey} type="password" autoComplete="new-password" maxLength={512} disabled={!setup.storageReady} />
            </label>
            {!setup.storageReady && <p className="text-xs text-muted-foreground">Set a private BETTER_AUTH_SECRET on the Hub server to store a key.</p>}
            {origin.startsWith("http:") && !requiresKey && <p className="text-xs text-amber-500">HTTP sends the key in plain text. Use HTTPS or a trusted private network.</p>}
          </>}
          {add.error && <p role="alert" className="text-xs text-destructive">{add.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={add.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={add.isPending || test.isPending || !name.trim() || (requiresKey && !setup.storageReady)}>{title}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  );
}

function InventoryCard({ orgId, connection, onRemove }: {
  orgId: string; connection: PrinterSummary; onRemove?: () => void;
}) {
  const client = useQueryClient();
  const sync = useMutation({
    mutationFn: () => api.syncInventory(connection.id),
    onSuccess: async () => {
      await Promise.all(["printers", "filaments", "plate-filaments", "print-queue", "print-runs"].map(
        key => client.invalidateQueries({ queryKey: [key, orgId] }),
      ));
    },
  });
  return <article className="min-w-0 rounded-xl border border-border bg-card p-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-32 flex-1">
        <h3 className="truncate font-medium">{connection.name}</h3>
        <p className="text-xs text-muted-foreground">{adapters[connection.kind]} · {connection.lastSyncedAt
          ? <>Last sync <time dateTime={connection.lastSyncedAt}>{new Date(connection.lastSyncedAt).toLocaleString()}</time></>
          : "No sync yet"}</p>
      </div>
      {onRemove && <>
        <Button size="sm" disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? "Syncing…" : "Sync now"}</Button>
        <Button size="icon" variant="ghost" disabled={sync.isPending} aria-label={`Disconnect ${connection.name}`} onClick={onRemove}>
          <Unplug className="size-4" aria-hidden="true" />
        </Button>
      </>}
    </div>
    {sync.isSuccess && <p role="status" className="text-xs text-muted-foreground">Active spools synced · {sync.data.synced}</p>}
    {sync.error && <p role="alert" className="text-xs text-destructive">{sync.error.message}</p>}
  </article>;
}

export function PrinterFleet({ orgId, inventory = false }: { orgId: string; inventory?: boolean }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState<PrinterSummary["kind"] | null>(null);
  const [removing, setRemoving] = useState<PrinterSummary | null>(null);
  const directory = useQuery({ queryKey: ["printers", orgId], queryFn: api.listPrinters });
  const remove = useMutation({
    mutationFn: api.removePrinter,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["printers", orgId] });
      setRemoving(null);
    },
  });
  if (directory.isError && inventory) return <p role="status">Inventory connections unavailable. You can still use the library.</p>;
  if (directory.isError) return <p role="status" className="pt-3 text-xs text-muted-foreground">Printer status unavailable. You can still use the queue.</p>;
  if (!directory.data) return null;
  const { setup } = directory.data;
  const items = directory.data.items.filter(item => isInventoryKind(item.kind) === inventory);
  const heading = inventory ? "Inventory connections" : "Printer status";
  if (!items.length && !setup) return null;
  return (
    <section aria-label={heading} className="space-y-2 border-b border-border py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{heading} <span className="ml-1 text-xs text-muted-foreground">
          {items.length ? (inventory ? "One-way import" : "Updates every 15 seconds") : "Optional"}
        </span></h2>
        {setup && <div className="flex flex-wrap gap-2">
          {inventory && <Button variant="outline" size="sm" onClick={() => setAdding("filaman")}>
            <Plus className="size-4" aria-hidden="true" /> Connect FilaMan
          </Button>}
          <Button variant="outline" size="sm" onClick={() => setAdding(inventory ? "spoolman" : "moonraker")}>
            <Plus className="size-4" aria-hidden="true" /> {inventory ? "Connect Spoolman" : "Connect printer"}
          </Button>
        </div>}
      </div>
      {!!items.length && <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {items.map(printer => {
          const onRemove = setup ? () => { remove.reset(); setRemoving(printer); } : undefined;
          return inventory ? <InventoryCard key={printer.id} connection={printer} orgId={orgId} onRemove={onRemove} />
            : <PrinterCard key={printer.id} printer={printer} orgId={orgId} onRemove={onRemove} />;
        })}
      </div>}
      {setup && adding && <ConnectPrinter initialKind={adding} orgId={orgId} setup={setup} onClose={() => setAdding(null)} />}
      {removing && <RemovePrintRecord title={`Disconnect ${removing.name}?`}
        description={inventory ? "Imported spools, assignments and print history stay in the library. Hub removes the connection and any saved key."
          : "Hub removes the connection, saved key, setup notes and observed jobs. The printer, queue and build records stay unchanged."}
        pending={remove.isPending} error={remove.error?.message}
        onClose={() => setRemoving(null)} onRemove={() => remove.mutate(removing.id)} />}
    </section>
  );
}
