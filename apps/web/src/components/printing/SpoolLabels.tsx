import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input } from "@enmesh/ui";
import type { FilamentDto } from "../../lib/api.js";

const code = (id: string) => `enmesh:spool:${id}`;
const barcode = (id: string) => `S${BigInt(`0x${id.replaceAll("-", "")}`).toString(10)}`;

export function findSpool(spools: FilamentDto[], value: string) {
  const trimmed = value.trim().toLowerCase();
  let id = trimmed.startsWith("enmesh:spool:") ? trimmed.slice(13) : trimmed;
  if (/^s\d{1,39}$/.test(id)) {
    try {
      const hex = BigInt(id.slice(1)).toString(16).padStart(32, "0");
      if (hex.length !== 32) return null;
      id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } catch { return null; }
  }
  return spools.find(spool => spool.id.toLowerCase() === id) ?? null;
}

function BarcodeImage({ value, format }: { value: string; format: "qrcode" | "code128" }) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import("bwip-js/browser").then(({ toSVG }) => {
      const svg = format === "qrcode" ? toSVG({ bcid: format, text: value, scale: 2, padding: 12 })
        : toSVG({ bcid: format, text: value, scale: 2, height: 12 });
      if (live) setSrc(`data:image/svg+xml,${encodeURIComponent(svg)}`);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [value, format]);
  if (failed) return <span role="alert">Label unavailable. Use the spool code above.</span>;
  return src ? <img src={src} alt={`${format === "qrcode" ? "QR" : "Barcode"} for ${value}`} className={format === "qrcode" ? "size-44 bg-white" : "h-auto max-w-full bg-white p-2"} /> : <span>Preparing label…</span>;
}

export function SpoolLabel({ spool, canWrite }: { spool: FilamentDto; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const label = code(spool.id);
  const tagController = useRef<AbortController | null>(null);
  useEffect(() => () => tagController.current?.abort(), []);
  function close(next: boolean) { if (!next) tagController.current?.abort(); setOpen(next); }
  async function printLabel() {
    try {
      const { toSVG } = await import("bwip-js/browser");
      const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
      const frame = document.createElement("iframe");
      frame.setAttribute("title", "Printable spool label");
      frame.style.position = "absolute";
      frame.style.width = "0";
      frame.style.height = "0";
      frame.style.border = "0";
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><style>@page{margin:0}body{font:14px sans-serif;width:80mm;margin:0;padding:4mm;box-sizing:border-box}svg{display:block;max-width:100%;height:auto;margin:3mm 0}svg:first-of-type{width:38mm;aspect-ratio:1}p{overflow-wrap:anywhere;margin:3px 0}</style><strong>${escape(spool.brand)} ${escape(spool.material)}</strong><p>${escape(spool.colorName)}</p>${toSVG({ bcid: "qrcode", text: label, scale: 2, padding: 12 })}${toSVG({ bcid: "code128", text: barcode(spool.id), scale: 1, height: 12 })}<p>${escape(label)}</p>`;
      frame.onload = () => { frame.contentWindow?.print(); window.setTimeout(() => frame.remove(), 30_000); };
      document.body.append(frame);
    } catch { setError("Could not prepare the label for printing."); }
  }
  async function writeTag() {
    const NDEF = (globalThis as typeof globalThis & { NDEFReader?: new () => { write: (value: string, options: { signal: AbortSignal }) => Promise<void> } }).NDEFReader;
    if (!NDEF) { setError("This browser cannot write NFC tags. Use the QR label."); return; }
    tagController.current?.abort();
    const controller = new AbortController(); tagController.current = controller;
    try { await new NDEF().write(label, { signal: controller.signal }); if (!controller.signal.aborted) setError("NFC tag written."); }
    catch { if (!controller.signal.aborted) setError("Could not write the tag. Try the QR label."); }
    finally { if (tagController.current === controller) tagController.current = null; }
  }
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Label</Button>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90dvh] min-w-0 space-y-3 overflow-y-auto p-5">
        <DialogTitle>Spool label</DialogTitle>
        <DialogDescription>Print or scan this label to find this spool in your library.</DialogDescription>
        <div className="space-y-1 text-sm"><strong>{spool.brand} {spool.material}</strong><p>{spool.colorName}</p>
          <p className="break-all font-mono text-xs">{label}</p></div>
        <div className="flex flex-wrap items-center gap-4"><BarcodeImage value={label} format="qrcode" /><BarcodeImage value={barcode(spool.id)} format="code128" /></div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void printLabel()}>Print label</Button>
          {canWrite && <Button variant="outline" onClick={() => void writeTag()}>Write NFC tag</Button>}
        </div>
        {error && <p role="status">{error}</p>}
      </DialogContent>
    </Dialog>
  </>;
}

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorCtor = new (options: { formats: string[] }) => Detector;
type NFCReader = { scan: (options: { signal: AbortSignal }) => Promise<void>; onreading: ((event: { message: { records: { data?: DataView; recordType: string }[] } }) => void) | null };

export function SpoolScanner({ spools, onMatch }: { spools: FilamentDto[]; onMatch: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const scanController = useRef<AbortController | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  function stop() {
    scanController.current?.abort(); scanController.current = null;
    stream.current?.getTracks().forEach(track => track.stop()); stream.current = null;
    setCameraActive(false);
  }
  useEffect(() => () => { scanController.current?.abort(); stream.current?.getTracks().forEach(track => track.stop()); }, []);
  function close(next: boolean) { if (!next) stop(); setOpen(next); }
  function match(raw: string) {
    const spool = findSpool(spools, raw);
    if (!spool) { setMessage("No matching spool in this library."); return; }
    setMessage(""); close(false); onMatch(spool.id);
  }
  async function camera() {
    stop(); const controller = new AbortController(); scanController.current = controller;
    setCameraActive(true);
    const Detector = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) { setMessage("Camera scanning is unavailable. Enter the code instead."); stop(); return; }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      if (controller.signal.aborted) { media.getTracks().forEach(track => track.stop()); return; }
      stream.current = media;
      if (!video.current) { media.getTracks().forEach(track => track.stop()); return; }
      video.current.srcObject = media;
      await video.current.play();
      const detector = new Detector({ formats: ["qr_code", "code_128"] });
      while (!controller.signal.aborted && stream.current === media && media.getVideoTracks().some(track => track.readyState === "live")) {
        const results = await detector.detect(video.current);
        if (controller.signal.aborted) break;
        if (results[0]) { match(results[0].rawValue); break; }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } catch { if (!controller.signal.aborted) setMessage("Camera scan failed. Enter the code instead."); }
    finally { if (scanController.current === controller) stop(); }
  }
  async function readTag() {
    stop(); const controller = new AbortController(); scanController.current = controller;
    const Reader = (globalThis as typeof globalThis & { NDEFReader?: new () => NFCReader }).NDEFReader;
    if (!Reader) { setMessage("NFC is unavailable. Enter the code instead."); stop(); return; }
    try {
      const reader = new Reader();
      reader.onreading = ({ message: tag }) => {
        if (controller.signal.aborted) return;
        const record = tag.records.find(item => item.recordType === "text" && item.data);
        if (record?.data) match(new TextDecoder().decode(record.data));
      };
      await reader.scan({ signal: controller.signal });
      if (!controller.signal.aborted) setMessage("Hold the spool tag near your device.");
    } catch { if (!controller.signal.aborted) setMessage("Could not read a tag. Enter the code instead."); }
  }
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Scan a spool</Button>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90dvh] min-w-0 space-y-3 overflow-y-auto p-5">
        <DialogTitle>Find a spool</DialogTitle>
        <DialogDescription>Scan a label, tap a tag, or enter the spool code.</DialogDescription>
        <form onSubmit={event => { event.preventDefault(); match(value); }} className="flex min-w-0 flex-wrap gap-2">
          <Input aria-label="Spool code" value={value} onChange={event => setValue(event.target.value)} className="min-w-0 flex-1" />
          <Button type="submit">Find spool</Button>
        </form>
        {cameraActive && <video ref={video} muted playsInline className="max-h-48 max-w-full" />}
        <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void camera()}>Scan with camera</Button>
          <Button variant="outline" onClick={() => void readTag()}>Read NFC tag</Button></div>
        {message && <p role="status">{message}</p>}
      </DialogContent>
    </Dialog>
  </>;
}
