import { Button } from "@enmesh/ui";
import { ArrowUpRight, History, Pencil, Star } from "lucide-react";
import { modes, type WorkshopRow } from "./workshop-status.js";
import { queueItemName } from "./checklist.js";

const adapters = { moonraker: "Moonraker", prusalink: "PrusaLink", bambu: "Bambu LAN", octoprint: "OctoPrint", spoolman: "", filaman: "" };
const date = (time: string) => new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function MachineRow({ row, wall, pinned, selected, pin, edit, select, history, build, showQueue }: {
  row: WorkshopRow; wall: boolean; pinned: boolean; selected: boolean;
  pin?: () => void; edit?: () => void; select: () => void; history: () => void;
  build: (modelSetId: string, buildId: string, name: string) => void; showQueue: () => void;
}) {
  const { printer, mode, name, label, state, active, item, reading, attention, stale, changed, next } = row;
  const { profile, lastSuccess, lastFailure } = printer;
  const target = item?.build ?? lastFailure?.build ?? lastSuccess?.build;
  const progress = reading?.progress == null ? null : Math.round(reading.progress * 100);
  const setup = lastSuccess?.setup;
  const lastSetup = [setup?.nozzle, setup?.material, setup?.enclosure, setup?.firmware].filter(Boolean).join(" · ");
  const facts = [
    reading?.layer != null && `Layer ${reading.layer}${reading.totalLayers ? " / " + reading.totalLayers : ""}`,
    reading?.nozzleC != null && `Nozzle ${Math.round(reading.nozzleC)}°C`,
    reading?.bedC != null && `Bed ${Math.round(reading.bedC)}°C`,
    reading?.remainingSeconds != null && !stale && `Est. ${Math.ceil(reading.remainingSeconds / 60)} min left`,
  ].filter(Boolean).join(" · ");
  const details = [profile.location, profile.group, profile.project, profile.nozzle, profile.material,
    ...(profile.labels ?? [])].filter(Boolean).join(" · ");
  return <li aria-label={name} className="grid min-w-0 items-center gap-3 border-b border-border px-3 py-3 last:border-0 sm:px-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)_auto] xl:gap-5">
    <div className="flex min-w-0 items-start gap-2.5">
      {edit && <input type="checkbox" className="mt-1 size-4 shrink-0 accent-teal-600" aria-label={"Select " + name}
        checked={selected} onChange={select} />}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="font-semibold">{name}</h3>
          {printer.servicePaused && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">Assignments paused</span>}
          {pin ? <Button size="icon" variant="ghost" aria-label={`Pin ${name}`} aria-pressed={pinned} className="size-7" onClick={pin}>
            <Star aria-hidden className={pinned ? "size-4 fill-amber-400 text-amber-500" : "size-4"} />
          </Button> : pinned && <Star aria-label="Pinned" className="size-3.5 fill-amber-400 text-amber-500" />}
        </div>
        <div className="text-xs leading-5 text-muted-foreground">{[profile.nickname && printer.name, adapters[printer.kind],
          mode !== "normal" && modes[mode] !== label && modes[mode]].filter(Boolean).join(" · ")}</div>
        {details && <p className="text-xs leading-5">{details}</p>}
      </div>
    </div>
    <div className="min-w-0 space-y-1 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`inline-flex items-center gap-1.5 font-semibold ${attention ? "text-amber-800 dark:text-amber-300" : active ? "text-teal-800 dark:text-teal-300" : ""}`}>
          <span className="size-2 rounded-full bg-current" />{label}
        </span>
        {label !== state && <span className="text-muted-foreground">{state}</span>}
        {printer.lastGoodAt && <span className="text-muted-foreground">{stale ? "Last good reading" : "Last contact"} <time dateTime={printer.lastGoodAt}>{date(printer.lastGoodAt)}</time></span>}
      </div>
      {next && <p className="font-medium text-amber-800 dark:text-amber-300">{next}</p>}
      {item && <p>Queue · {item.build ? item.build.name + " · " + item.build.plate : queueItemName(item)}</p>}
      {reading?.filename && <p>{stale ? "Last seen" : "Device"} · {reading.filename}</p>}
      {progress != null && <div className="flex items-center gap-2">
        <div role="progressbar" aria-label={`${name} ${stale ? "last seen " : ""}progress`} aria-valuenow={progress}
          className="h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-muted">
          <div className={stale ? "h-full bg-muted-foreground" : "h-full bg-primary"} style={{ width: progress + "%" }} />
        </div>
        <span className="font-mono tabular-nums">{progress}%{stale && " · stale"}</span>
      </div>}
      {facts && <p className="text-muted-foreground">{stale && "Last seen · "}{facts}</p>}
      {lastFailure && <p>Last result · Failed · {lastFailure.filename || "Unnamed job"} · {date(lastFailure.endedAt ?? lastFailure.lastSeenAt)}</p>}
      {lastSuccess && <p className="text-muted-foreground">Last success · {lastSuccess.filename || "Unnamed job"} · {date(lastSuccess.endedAt ?? lastSuccess.lastSeenAt)}
        {lastSetup && " · " + lastSetup}</p>}
      {!!changed.length && <p className="text-amber-800 dark:text-amber-300">Changed since then · {changed.join(", ")}</p>}
    </div>
    {!wall && <div className="flex flex-wrap items-center gap-1.5 xl:max-w-52 xl:justify-end">
      {target && <Button variant="secondary" size="sm" onClick={() => build(target.modelSetId, target.buildId, target.name)}>
        {item?.build ? "Open build" : "Last build"}<ArrowUpRight className="size-3" aria-hidden /></Button>}
      {item && <Button variant="outline" size="sm" onClick={showQueue}>Queue</Button>}
      <Button variant={printer.openJobs ? "primary" : "outline"} size="sm" aria-label={"Job history for " + name} onClick={history}>
        <History className="size-3.5" aria-hidden />{printer.openJobs ? "Review jobs" : "History"}
      </Button>
      {edit && <Button size="icon" variant="ghost" aria-label={"Edit " + name} onClick={edit}><Pencil className="size-3.5" aria-hidden /></Button>}
    </div>}
  </li>;
}
