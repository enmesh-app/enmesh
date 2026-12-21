import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import { isInventoryKind, type PrinterAction, type PrinterDirectory, type PrinterInput, type PrinterStatus, type PrinterSummary } from "@enmesh/shared";
import { Plus, Printer, Unplug } from "lucide-react";
import { api } from "../../lib/api.js";
import { PrintSelect, RemovePrintRecord } from "./PrintControls.js";

const labels: Record<PrinterStatus["state"], string> = {
  busy: "Busy", attention: "Needs attention", ready: "Ready", idle: "Idle", printing: "Printing", paused: "Paused", complete: "Complete", cancelled: "Cancelled",
  error: "Printer error", starting: "Starting", offline: "Offline", blocked: "Address blocked",
  unauthorized: "Key required or rejected", unavailable: "Status unavailable", key_unreadable: "Saved key unreadable",
};

const adapters = { moonraker: "Moonraker", prusalink: "PrusaLink", bambu: "Bambu LAN", octoprint: "OctoPrint", spoolman: "Spoolman", filaman: "FilaMan" };
const actions: PrinterAction[] = ["upload", "start", "pause", "resume", "cancel"];
const actionName: Record<PrinterAction, string> = { upload: "Upload", start: "Start", pause: "Pause", resume: "Resume", cancel: "Cancel" };
const otherActions = ["Object exclusion", "Filament change", "Bed checks", "Temperature", "Fan", "Movement", "Extrusion",
  "Leveling", "Light", "Power", "Saved macros"];

function PrinterCard({ orgId, printer, onRemove, onManage, onReconnect }: {
  orgId: string; printer: PrinterSummary; onRemove?: () => void; onManage?: () => void; onReconnect?: () => void;
}) {
  const status = useQuery({
    queryKey: ["printer-status", orgId, printer.id, printer.control?.version],
    queryFn: ({ signal }) => api.printerStatus(printer.id, signal),
    enabled: !printer.control?.disconnected,
    refetchInterval: 15_000,
    retry: false,
    gcTime: 0,
  });
  const reading = printer.control?.disconnected || status.isError ? undefined : status.data;
  const state = reading?.state ?? "unavailable";
  const tone = state === "printing" ? "accent" : state === "paused" ? "warning"
    : state === "idle" || state === "complete" ? "success" : "neutral";
  const percent = reading?.progress == null ? null : Math.round(reading.progress * 100);
  return (
    <article className="min-w-0 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Printer className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h3 className="min-w-20 flex-1 truncate text-sm font-medium" title={printer.name}>{printer.name}</h3>
        <Badge tone={tone}>{printer.control?.disconnected ? "Disconnected" : status.isPending ? "Connecting…" : labels[state]}</Badge>
        {onRemove && !printer.control?.disconnected && <Button size="icon" variant="ghost" aria-label={`Disconnect ${printer.name}`} onClick={onRemove}>
          <Unplug className="size-4" aria-hidden="true" />
        </Button>}
      </div>
      <p className="text-xs text-muted-foreground">{adapters[printer.kind]} · {printer.control?.disconnected ? "History kept" : printer.control?.allowed.length ? "Selected controls enabled" : "Read only"}</p>
      {onReconnect && printer.control?.disconnected && <Button size="sm" variant="outline" onClick={onReconnect}>Reconnect</Button>}
      {onManage && !printer.control?.disconnected && <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onManage}>Controls and history</Button>
        {onReconnect && <Button size="sm" variant="ghost" onClick={onReconnect}>Edit connection</Button>}
      </div>}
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

function ConnectPrinter({ orgId, setup, onClose, initialKind, reconnect }: {
  initialKind: PrinterSummary["kind"];
  orgId: string; setup: NonNullable<PrinterDirectory["setup"]>; onClose: () => void; reconnect?: PrinterSummary;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState(initialKind);
  const inventory = isInventoryKind(kind);
  const filaman = kind === "filaman";
  const title = inventory ? "Connect " + adapters[kind] : "Connect printer";
  const [username, setUsername] = useState("");
  const [serial, setSerial] = useState("");
  const [selected, setSelected] = useState(reconnect?.control?.origin ?? "");
  const current = reconnect?.control?.origin;
  const available = inventory ? setup.spoolmanOrigins : kind === "bambu" ? setup.bambuOrigins : setup.availableOrigins;
  const origins = current && reconnect.kind === kind ? [current, ...available] : available;
  const origin = origins.includes(selected) ? selected : origins[0] ?? "";
  const addressLabel = inventory ? adapters[kind] + " address" : "Printer address";
  const variable = inventory ? "ENMESH_SPOOLMAN_ORIGINS" : kind === "bambu" ? "ENMESH_BAMBU_ORIGINS" : "ENMESH_PRINTER_ORIGINS";
  const requiresKey = kind === "bambu" || (kind === "prusalink" && !!username);
  const [name, setName] = useState(reconnect?.name ?? "");
  const [samePrinter, setSamePrinter] = useState(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const test = useMutation({ mutationFn: api.testFilaMan, gcTime: 0 });
  const probe = useMutation({ mutationFn: () => api.testPrinter(connection()), gcTime: 0, retry: false, networkMode: "always" });
  const connection = (): PrinterInput => ({
    name, kind, origin,
    apiKey: filaman ? undefined : keyInput.current?.value.trim() || undefined,
    username: kind === "prusalink" && username ? username : undefined,
    serial: kind === "bambu" ? serial : undefined,
  });
  const add = useMutation({
    mutationFn: async () => {
      if (reconnect) await api.reconnectPrinter(reconnect.id, { version: reconnect.control!.version, confirmSamePrinter: true, connection: connection() });
      else await api.addPrinter(connection());
    },
    retry: false, networkMode: "always",
    gcTime: 0,
    onSuccess: async () => {
      await Promise.all(["printers", "workshop", "plate-plans"].map(name => client.invalidateQueries({ queryKey: [name, orgId] })));
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !add.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] min-w-0 space-y-4 overflow-y-auto p-5">
        <DialogTitle className="pr-10">{reconnect ? "Reconnect " + reconnect.name : title}</DialogTitle>
        <DialogDescription>{inventory
          ? `Sync now copies active spools into this workspace. Hub never writes to ${adapters[kind]}.`
          : "Everyone in this workspace can see printer status and the active filename. New connections begin read only."}</DialogDescription>
        {filaman && <p className="rounded-lg bg-muted/60 p-3 text-sm">
          In FilaMan, open Admin → Plugins → Browse Plugins. Install and enable Spoolman API.
          If you use its IP filter, allow the Hub server.
        </p>}
        {reconnect && <p className="text-sm">Enter the key again if needed. Changing the connection turns off printer controls and camera access.</p>}
        {!inventory && <div className="grid gap-1.5 text-sm">Adapter
          <PrintSelect label="Adapter" value={kind} disabled={add.isPending} onChange={value => {
            setKind(value as PrinterSummary["kind"]); setSelected(""); setSamePrinter(false); setUsername(""); setSerial(""); probe.reset(); add.reset();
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
            <Input value={name} required maxLength={80}
              onChange={event => { setName(event.target.value); probe.reset(); }} placeholder={inventory ? "Workshop spools" : "Workshop printer"} />
          </label>
          <div className="grid min-w-0 gap-1.5">{addressLabel}
            <PrintSelect label={addressLabel} value={origin} onChange={value => {
              setSelected(value); setSamePrinter(false); test.reset(); probe.reset(); add.reset();
            }} disabled={add.isPending || test.isPending}
              options={origins.map(value => ({ value, label: value }))} />
          </div>
          {kind === "prusalink" && <label className="grid gap-1.5">PrusaLink username
            <Input value={username} pattern="[a-zA-Z0-9._@\-]+" maxLength={80} placeholder="Leave blank for API key authentication"
              onChange={event => { setUsername(event.target.value); probe.reset(); }} />
          </label>}
          {kind === "bambu" && <label className="grid gap-1.5">Printer serial number
            <Input required value={serial} pattern="[a-zA-Z0-9]{6,32}" onChange={event => { setSerial(event.target.value.trim()); probe.reset(); }} />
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
              <Input ref={keyInput} key={kind + origin + requiresKey} name="key" required={requiresKey} type="password" autoComplete="new-password" maxLength={512} disabled={!setup.storageReady} onChange={() => probe.reset()} />
            </label>
            {!setup.storageReady && <p className="text-xs text-muted-foreground">Set a private BETTER_AUTH_SECRET on the Hub server to store a key.</p>}
            {origin.startsWith("http:") && !requiresKey && <p className="text-xs text-amber-500">HTTP sends the key in plain text. Use HTTPS or a trusted private network.</p>}
          </>}
          {!inventory && <div className="space-y-2 rounded-lg border border-border p-3">
            <Button type="button" size="sm" variant="outline" disabled={add.isPending || probe.isPending || !name.trim()}
              onClick={() => probe.mutate()}>{probe.isPending ? "Checking…" : "Test printer connection"}</Button>
            {probe.data && <p role="status">Device reports {labels[probe.data.state]}. {probe.data.state === "unauthorized" ? "Check the key and account." : probe.data.state === "blocked" ? "Check the approved address." :
              probe.data.state === "offline" || probe.data.state === "unavailable" ? "Check power, network reachability and the address." : ""}</p>}
            {probe.error && <p role="alert">{probe.error.message}</p>}
          </div>}
          {reconnect && <label className="flex items-start gap-2"><input type="checkbox" checked={samePrinter} onChange={event => setSamePrinter(event.target.checked)} />
            I checked this is the same physical printer. Keep its notes and print history.</label>}
          {add.error && <p role="alert" className="text-xs text-destructive">{add.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={add.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={add.isPending || test.isPending || !name.trim() || (!!reconnect && !samePrinter) || (requiresKey && !setup.storageReady)}>{reconnect ? "Reconnect printer" : title}</Button>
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

function PrinterControls({ orgId, printer, onClose }: { orgId: string; printer: PrinterSummary; onClose: () => void }) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<"pause" | "resume" | "cancel" | null>(null);
  const [inspected, setInspected] = useState(false);
  const [check, setCheck] = useState<Awaited<ReturnType<typeof api.checkPrinter>> | null>(null);
  const [grants, setGrants] = useState(printer.control?.grants ?? { owner: [], admin: [] });
  const refresh = async () => {
    setInspected(false);
    const fresh = await api.checkPrinter(printer.id);
    if (fresh.version !== printer.control?.version) throw new Error("The connection changed. Reopen the printer.");
    setCheck(fresh);
    await client.invalidateQueries({ queryKey: ["printers", orgId] });
  };
  const inspect = useMutation({ mutationFn: refresh, retry: false, networkMode: "always" });
  const save = useMutation({
    mutationFn: () => api.setPrinterGrants(printer.id, { version: printer.control!.version, grants }),
    retry: false, networkMode: "always", onSuccess: async () => { setCheck(null); await client.invalidateQueries({ queryKey: ["printers", orgId] }); onClose(); },
  });
  const command = useMutation({
    mutationFn: async (action: "pause" | "resume" | "cancel") => {
      if (!check?.status.jobId || !["printing", "paused"].includes(check.status.state)) throw new Error("Check the current job.");
      return api.controlPrinter(printer.id, { action, version: check.version, checkedAt: check.checkedAt,
        jobId: check.status.jobId, state: check.status.state as "printing" | "paused", confirm: true });
    },
    retry: false, networkMode: "always", onSettled: () => {
      setConfirm(null); setCheck(null);
      void client.invalidateQueries({ queryKey: ["printer-status", orgId, printer.id] });
    },
  });
  const reconcile = useMutation({
    mutationFn: (id: string) => api.reconcilePrinter(printer.id, { requestId: id, version: check!.version, checkedAt: check!.checkedAt, confirm: true }),
    retry: false, networkMode: "always", onSettled: () => { setCheck(null); void client.invalidateQueries({ queryKey: ["printers", orgId] }); },
  });
  const control = printer.control;
  const can = (action: PrinterAction) => control?.allowed.includes(action) ?? false;
  const toggle = (role: "owner" | "admin", action: PrinterAction) => setGrants(current => {
    const selected = new Set<PrinterAction>(current[role]);
    if (selected.has(action)) {
      selected.delete(action);
      if (action === "upload") selected.delete("start");
    } else {
      selected.add(action);
      if (action === "start") selected.add("upload");
    }
    return { ...current, [role]: actions.filter(value => selected.has(value)) };
  });
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] max-w-xl space-y-4 overflow-y-auto p-5 [overflow-wrap:anywhere]">
      <DialogTitle className="pr-10">{printer.name}</DialogTitle>
      <DialogDescription>{adapters[printer.kind]} · Check the current job before sending a command.</DialogDescription>
      <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
        <Button size="sm" variant="outline" disabled={inspect.isPending || command.isPending} onClick={() => { setConfirm(null); setCheck(null); inspect.mutate(); }}>
          {inspect.isPending ? "Checking…" : "Check current job"}</Button>
        {check && <p role="status">{labels[check.status.state]} · {check.status.filename ?? "No filename"} · {check.status.jobId ? "Job " + check.status.jobId : "Job ID unknown"}</p>}
        {inspect.error && <p role="alert">{inspect.error.message}</p>}
        {check && !check.history.some(r => ["pending", "unknown"].includes(r.outcome)) && printer.kind === "prusalink" && check.status.jobId && <div className="flex flex-wrap gap-2">
          {(["pause", "resume", "cancel"] as const).filter(action => can(action) &&
            (action === "cancel" ? ["printing", "paused"].includes(check.status.state) : action === "resume" ? check.status.state === "paused" : check.status.state === "printing"))
            .map(action => <Button size="sm" variant="outline" key={action} onClick={() => setConfirm(action)}>{actionName[action]}</Button>)}
        </div>}
        {confirm && check && <div className="rounded-lg bg-muted p-3">
          <p>{actionName[confirm]} {check.status.state} job {check.status.jobId} · {check.status.filename ?? "Filename unknown"} on {printer.name}? Inspect the device before you continue.</p>
          <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => setConfirm(null)}>Back</Button>
            <Button size="sm" disabled={command.isPending} onClick={() => command.mutate(confirm)}>Confirm {actionName[confirm].toLowerCase()}</Button></div>
        </div>}
        {command.error && <p role="alert">{command.error.message} Check the device before another command.</p>}
      </div>
      {!!check?.history.length && <div className="space-y-2 text-sm">
        <h3 className="font-medium">Recent requests</h3>
        {check.history.some(entry => entry.recoverable) &&
          <label className="flex items-start gap-2"><input type="checkbox" checked={inspected} onChange={event => setInspected(event.target.checked)} />
            I inspected the device and checked the old request against its current job.</label>}
        {check.history.map(entry => <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
          <div className="min-w-0 break-words">
            <p>{actionName[entry.action]} · {entry.outcome} · {entry.filename ?? entry.jobId ?? "Unknown job"}</p>
            <p className="text-xs text-muted-foreground">{new Date(entry.requestedAt).toLocaleString()}</p>
            {!entry.recoverable && entry.action === "start" && entry.outcome === "unknown" && <p>Resolve the start in Print Queue.</p>}
          </div>
          {entry.recoverable && entry.jobId && check.status.jobId && entry.jobId !== check.status.jobId &&
            <p role="alert">This request was for job {entry.jobId}. The printer now reports job {check.status.jobId}. Check both before continuing.</p>}
          {entry.recoverable && <Button size="sm" variant="outline" disabled={reconcile.isPending || !inspected}
            onClick={() => reconcile.mutate(entry.id)}>I checked the device</Button>}
        </div>)}
      </div>}
      {command.isSuccess && !check && <p role="status">Printer acknowledged the request. Check the current job for its status.</p>}
      {reconcile.isSuccess && !check && <p role="status">Device checked. Hub did not repeat the command.</p>}
      {reconcile.error && <p role="alert">{reconcile.error.message}</p>}
      <div className="rounded-lg border border-border p-3 text-sm">
        <h3 className="font-medium">What this connection supports</h3>
        <p>Monitor status · {control?.disconnected ? "Disconnected" : "Connected"}</p>
        <div className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-3">{actions.map(action =>
          <p key={action}>{actionName[action]} · {control?.supported.includes(action) ? can(action) ? "Allowed" : "Off" : "Unavailable"}</p>)}</div>
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Other device functions</summary>
          <div className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-3">
            {otherActions.map(action => <p key={action}>{action} · Unavailable</p>)}
          </div>
        </details>
        {control?.enabled && !control.grants && <p className="mt-2 text-xs">The workspace owner manages controls by role.</p>}
        {control && control.supported.length > 0 && !control.enabled && <p role="status">Server access for commands is off. Ask the server owner to allow this address.</p>}
      </div>
      {control?.grants && control.supported.length > 0 && <details className="space-y-3 rounded-lg border border-border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Allow controls by role</summary>
        <p className="text-xs text-muted-foreground">Members and viewers can only monitor. Start also needs permission to upload.</p>
        {(["owner", "admin"] as const).map(role => <fieldset key={role} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <legend className="mb-1 capitalize">{role}</legend>
          {actions.map(action => <label key={action} className="flex items-center gap-2">
            <input type="checkbox" checked={grants[role].includes(action)} disabled={!control.supported.includes(action)}
              onChange={() => toggle(role, action)} />{actionName[action]}</label>)}
        </fieldset>)}
        <Button size="sm" disabled={save.isPending || !control.enabled} onClick={() => save.mutate()}>Save controls</Button>
        {save.error && <p role="alert">{save.error.message}</p>}
      </details>}
      <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
    </DialogContent>
  </Dialog>;
}

export function PrinterFleet({ orgId, inventory = false }: { orgId: string; inventory?: boolean }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState<PrinterSummary["kind"] | null>(null);
  const [removing, setRemoving] = useState<PrinterSummary | null>(null);
  const [managing, setManaging] = useState<PrinterSummary | null>(null);
  const [reconnecting, setReconnecting] = useState<PrinterSummary | null>(null);
  const directory = useQuery({ queryKey: ["printers", orgId], queryFn: api.listPrinters });
  const remove = useMutation({
    mutationFn: api.removePrinter,
    onSuccess: async () => {
      await Promise.all(["printers", "workshop", "plate-plans"].map(name => client.invalidateQueries({ queryKey: [name, orgId] })));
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
            : <PrinterCard key={printer.id} printer={printer} orgId={orgId} onRemove={onRemove}
              onManage={setup ? () => setManaging(printer) : undefined}
              onReconnect={setup ? () => setReconnecting(printer) : undefined} />;
        })}
      </div>}
      {setup && adding && <ConnectPrinter initialKind={adding} orgId={orgId} setup={setup} onClose={() => setAdding(null)} />}
      {setup && reconnecting && <ConnectPrinter initialKind={reconnecting.kind} reconnect={reconnecting} orgId={orgId} setup={setup} onClose={() => setReconnecting(null)} />}
      {managing && <PrinterControls printer={managing} orgId={orgId} onClose={() => setManaging(null)} />}
      {removing && <RemovePrintRecord title={`Disconnect ${removing.name}?`}
        description={inventory ? "Imported spools, assignments and print history stay in the library. Hub removes the connection and any saved key."
          : "Hub removes this connection and saved key. The printer, setup notes and print history stay here for a later reconnect."}
        pending={remove.isPending} error={remove.error?.message}
        onClose={() => setRemoving(null)} onRemove={() => remove.mutate(removing.id)} />}
    </section>
  );
}
