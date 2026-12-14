import { MAX_COVER_BYTES } from "./client.js";
import { browser, hostPermission, webUrl, type SourcePage } from "./browser.js";

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const text = (id: string, value: string) => { document.getElementById(id)!.textContent = value; };
const preview = document.getElementById("preview") as HTMLImageElement;
const load = field("load-preview");
const cover = field("cover");
const local = field("local-file");
const download = field("download");
const change = field("change-file");
const files = field("files");
const details = document.getElementById("capture-details") as HTMLDetailsElement;

function address(value: string) {
  try { return webUrl(value); } catch { return undefined; }
}

export function showFiles(open: boolean) {
  files.hidden = !open;
  change.setAttribute("aria-expanded", String(open));
  change.textContent = open ? "Hide choices" : "Change file";
}
change.addEventListener("click", () => showFiles(files.hidden));
field("clear-file").addEventListener("click", () => {
  local.value = "";
  local.dispatchEvent(new Event("input", { bubbles: true }));
});

export function refreshReview() {
  const file = local.files?.item(0);
  const url = address(download.value);
  const host = address(field("source-url").value)?.hostname;
  const creator = field("creator").value.trim();
  const license = field("license").value.trim();
  const rights = (document.getElementById("rights") as HTMLSelectElement).selectedOptions[0]?.textContent;
  text("source-host", host || (file ? "Local file" : url?.hostname || "New model"));
  text("model-title", field("model-name").value.trim() || "Name your model");
  text("model-creator", creator ? "By " + creator : "Unknown creator");
  text("model-license", [license || "License unknown", rights].filter(Boolean).join(" · "));
  let path = url?.pathname.split("/").pop() || "";
  try { path = decodeURIComponent(path); } catch { /* Keep the literal path. */ }
  const filename = field("filename").value.trim() || file?.name || path;
  text("file-label", file ? filename : url ? [filename, url.host].filter(Boolean).join(" · ") : "Choose a model file");
  field("clear-file").hidden = !file;
  download.disabled = !!file;
}

function displayImage(src?: string) {
  if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
  preview.hidden = !src;
  field("placeholder").hidden = !!src;
  load.hidden = !!src || !address(cover.value);
  if (src) preview.src = src;
  else preview.removeAttribute("src");
}

function unavailable() {
  displayImage();
  text("preview-status", "Preview unavailable. You can still capture the model.");
}

preview.addEventListener("error", unavailable);
cover.addEventListener("input", () => {
  displayImage();
  text("preview-status", "");
});
load.addEventListener("click", async () => {
  const url = address(cover.value);
  if (!url) return;
  load.disabled = true;
  try {
    if (!await browser.permissions.request({ origins: [hostPermission(url)] })) throw new Error();
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer",
      redirect: "error", signal: AbortSignal.timeout(10000) });
    const type = response.headers.get("content-type")?.split(";")[0] ?? "";
    if (!response.ok || !response.body || !/^image\/(png|jpeg|webp|avif|gif)$/i.test(type)) throw new Error();
    const reader = response.body.getReader();
    const chunks: ArrayBuffer[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_COVER_BYTES) { await reader.cancel(); throw new Error(); }
      chunks.push(Uint8Array.from(value).buffer);
    }
    if (url.href !== address(cover.value)?.href) return;
    text("preview-status", "");
    displayImage(URL.createObjectURL(new Blob(chunks, { type })));
  } catch {
    if (url.href === address(cover.value)?.href) unavailable();
  } finally { load.disabled = false; }
});

export function startReview(source: SourcePage) {
  const choices = document.getElementById("file-choices") as HTMLSelectElement;
  if ((source.downloads?.length ?? 0) > 1) {
    download.value = "";
    choices.parentElement!.hidden = false;
    for (const value of source.downloads!) {
      const url = address(value);
      if (url) choices.add(new Option(url.host + url.pathname, value));
    }
    choices.addEventListener("change", () => {
      local.value = "";
      download.value = choices.value;
      refreshReview();
    });
    download.addEventListener("input", () => { choices.value = ""; });
  }
  showFiles(!download.value);
  details.open = !field("model-name").value.trim();
  displayImage(source.thumbnail);
  refreshReview();
}
const form = document.getElementById("capture-form")!;
form.addEventListener("input", refreshReview);
form.addEventListener("invalid", event => {
  if (details.contains(event.target as Node)) details.open = true;
  else showFiles(true);
}, true);
