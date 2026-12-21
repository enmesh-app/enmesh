import { useEffect, useState } from "react";
import type { WorkshopPrinter } from "@enmesh/shared";
import { Button, Input } from "@enmesh/ui";
import { apiFetch } from "../../lib/api.js";

type Settings = { configured: boolean; enabled: boolean; record: boolean; imageCheck: boolean; membersCanView: boolean; retentionHours: number };
type Frame = { id: string; capturedAt: string };

export function WorkshopCamera({ orgId, printer, canManage }: { orgId: string; printer: WorkshopPrinter; canManage: boolean }) {
  const path = `/api/v1/workshop-cameras/${printer.id}`;
  const [settings, setSettings] = useState<Settings>();
  const [frames, setFrames] = useState<Frame[]>([]);
  const [image, setImage] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [advice, setAdvice] = useState("");

  useEffect(() => {
    let active = true;
    setImage(undefined);
    setFrames([]);
    setAdvice("");
    setSelected(undefined);
    setPlaying(false);
    setError("");
    setSettings(undefined);
    apiFetch<Settings>(path).then(value => { if (active) setSettings(value); })
      .catch(() => { if (active) setError("Camera settings are unavailable."); });
    return () => { active = false; };
  }, [path, orgId]);

  useEffect(() => {
    if (!settings?.enabled) { setImage(undefined); return; }
    setImage(undefined);
    let active = true;
    let objectUrl: string | undefined;
    async function refresh() {
      try {
        const headers = new Headers({ "X-Enmesh-Org-Id": orgId });
        const response = await fetch(`${path}/${selected ? `frames/${selected}` : "live"}`, {
          credentials: "include", headers, cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const next = URL.createObjectURL(await response.blob());
        if (active) { setImage(next); if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = next; setError(""); }
        else URL.revokeObjectURL(next);
      } catch { if (active) { setImage(undefined); setError("Camera image is unavailable. Check access or the source."); } }
    }
    void refresh();
    const timer = selected ? undefined : window.setInterval(() => void refresh(), 5000);
    return () => { active = false; if (timer) window.clearInterval(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [orgId, path, selected, settings?.enabled]);

  useEffect(() => {
    if (!settings?.enabled || !settings.record) { setFrames([]); return; }
    let active = true;
    async function load() {
      try {
        const data = await apiFetch<{ items: Frame[] }>(`${path}/frames`);
        if (active) {
          setFrames(data.items);
          setSelected(id => data.items.some(frame => frame.id === id) ? id : undefined);
        }
      } catch {
        if (active) { setFrames([]); setSelected(undefined); setPlaying(false); }
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [orgId, path, settings?.enabled, settings?.record, settings?.retentionHours]);

  useEffect(() => {
    if (!playing || !frames.length) return;
    const index = frames.findIndex(frame => frame.id === selected);
    const timer = window.setTimeout(() => {
      if (index <= 0) setPlaying(false);
      else setSelected(frames[index - 1]?.id);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [playing, frames, selected]);

  async function save(next: Settings) {
    setBusy(true);
    try {
      const updated = await apiFetch<Settings>(path, { method: "PUT", body: JSON.stringify({
        enabled: next.enabled, record: next.record, imageCheck: next.imageCheck,
        membersCanView: next.membersCanView, retentionHours: next.retentionHours,
      }) });
      if (!updated.record || !updated.enabled || updated.retentionHours !== settings?.retentionHours) {
        setPlaying(false);
        setSelected(undefined);
        setFrames([]);
      }
      setAdvice("");
      setSettings(updated);
      setError("");
    } catch { setError("Camera settings could not be saved."); }
    finally { setBusy(false); }
  }

  if (!settings) return <p role="status">{error || "Loading camera…"}</p>;
  if (!settings.configured) return <p className="text-sm text-muted-foreground">No private camera source is configured for {printer.name}.</p>;
  return <section aria-label={`${printer.name} camera`} className="space-y-3 rounded-lg border p-3 text-sm">
    <h3 className="font-semibold">Private camera · {printer.name}</h3>
    {settings.enabled ? <div className="overflow-hidden rounded-md bg-black">
      {image ? <img src={image} alt={selected ? `Saved view from ${printer.name}` : `Live view of ${printer.name}`} className="max-h-72 w-full object-contain" />
        : <div className="flex h-40 items-center justify-center text-white">Waiting for image</div>}
    </div> : <p className="text-muted-foreground">Camera viewing is off.</p>}
    {settings.enabled && settings.record && <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => { setPlaying(false); setSelected(undefined); }}>Live</Button>
        <Button size="sm" variant="outline" disabled={!frames.length} onClick={() => { if (!playing) setSelected(frames.at(-1)?.id); setPlaying(!playing); }}>{playing ? "Pause" : "Play saved stills"}</Button>
      </div>
      <p className="text-muted-foreground">{frames.length} recent stills · newest first · keep for {settings.retentionHours} hours</p>
      <div className="flex max-w-full gap-1 overflow-x-auto pb-1">
        {frames.slice(0, 30).map(frame => <Button key={frame.id} size="sm" variant={selected === frame.id ? "secondary" : "outline"}
          onClick={() => { setPlaying(false); setSelected(frame.id); }}>{new Date(frame.capturedAt).toLocaleTimeString()}</Button>)}
      </div>
    </div>}
    {canManage && <div className="space-y-2 border-t pt-3">
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={event => void save({ ...settings, enabled: event.target.checked, record: false, imageCheck: false, membersCanView: false })} />Allow live viewing</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.record} disabled={busy || !settings.enabled} onChange={event => void save({ ...settings, record: event.target.checked, imageCheck: false })} />Save stills during active prints</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.membersCanView} disabled={busy || !settings.enabled} onChange={event => void save({ ...settings, membersCanView: event.target.checked })} />Share viewing with workspace members</label>
      <p className="text-muted-foreground">Only owners and admins can view by default. Turning off live viewing or recording deletes saved stills.</p>
      <label className="flex items-center gap-2">Keep stills (hours)
        <Input type="number" className="w-20" min={1} max={168} key={settings.retentionHours} defaultValue={settings.retentionHours} disabled={busy || !settings.record}
          onBlur={event => {
            const hours = event.target.valueAsNumber;
            if (event.target.validity.valid && Number.isInteger(hours) && hours !== settings.retentionHours) {
              void save({ ...settings, retentionHours: hours });
            } else event.target.value = String(settings.retentionHours);
          }} />
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.imageCheck} disabled={busy || !settings.enabled || !settings.record}
        onChange={event => void save({ ...settings, imageCheck: event.target.checked })} />Allow advisory image checks</label>
      <p className="text-muted-foreground">Hub compares recent stills locally. A sudden change or frozen view is a reason to check the print. Hub cannot confirm a failure or control the printer from this view.</p>
      {settings.imageCheck && settings.record && <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        setBusy(true); try {
          const result = await apiFetch<{ explanation: string }>(`${path}/check`, { method: "POST" });
          setAdvice(result.explanation); setError("");
        } catch { setError("Image check is unavailable."); } finally { setBusy(false); }
      }}>Check recent views</Button>}
      {advice && <p role="status">{advice}</p>}
      <Button size="sm" variant="outline" disabled={busy || !frames.length} onClick={async () => {
        setBusy(true); try { await apiFetch(`${path}/frames`, { method: "DELETE" }); setFrames([]); setSelected(undefined); setPlaying(false); setAdvice(""); } catch { setError("Saved stills could not be deleted."); } finally { setBusy(false); }
      }}>Delete saved stills</Button>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
