import type { Choice } from "./transfers.js";
import { MAX_COVER_BYTES, MAX_MODEL_BYTES } from "./client.js";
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

function filename(url: URL) {
  const path = url.pathname.split("/").pop() || "Download";
  try { return decodeURIComponent(path); } catch { return path; }
}

function localLabel(file: File) {
  const size = file.size < 1024 ? file.size + " bytes" : file.size < 1024 * 1024
    ? (file.size / 1024).toFixed(1) + " KiB" : (file.size / 1024 / 1024).toFixed(2) + " MiB";
  return file.name + " · " + size + (file.size > MAX_MODEL_BYTES ? " · Over limit" : file.size ? "" : " · Empty");
}

const pageChoices: Array<{ check: HTMLInputElement; choice: Choice }> = [];
export function selectedFiles(): Choice[] {
  const manual = address(download.value);
  const files: Choice[] = local.files?.length
    ? Array.from(local.files, source => ({ source, label: localLabel(source) }))
    : manual ? [{ source: manual, label: filename(manual) + " · " + manual.host }]
    : pageChoices.filter(row => row.check.checked).map(row => row.choice);
  const override = field("filename").value.trim();
  if (files.length === 1 && override) {
    return [{ ...files[0]!, filename: override, label: override + " · " + files[0]!.label }];
  }
  return files;
}

export function refreshReview() {
  const selected = selectedFiles();
  const url = address(download.value);
  const file = local.files?.length;
  const host = address(field("source-url").value)?.hostname;
  const creator = field("creator").value.trim();
  const license = field("license").value.trim();
  const rights = (document.getElementById("rights") as HTMLSelectElement).selectedOptions[0]?.textContent;
  text("source-host", host || (file ? "Local file" : url?.hostname || "New model"));
  text("model-title", field("model-name").value.trim() || "Name your model");
  text("model-creator", creator ? "By " + creator : "Unknown creator");
  text("model-license", [license || "License unknown", rights].filter(Boolean).join(" · "));
  const count = selected.length;
  text("file-label", count > 1 ? count + " files selected" : selected[0]?.label ?? "Choose model files");
  field("clear-file").hidden = !file;
  field("filename").disabled = count > 1;
  download.disabled = !!file;
  for (const row of pageChoices) row.check.disabled = !!file || !!download.value;
  text("capture-button", count > 1 ? "Capture " + count + " files" : "Capture model");
  const list = document.getElementById("transfer-list")!;
  list.replaceChildren(...selected.map(item => {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = item.label;
    const status = document.createElement("strong");
    row.append(name, status);
    return row;
  }));
  list.hidden = count < 2;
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
  const choices = document.getElementById("file-choices")!;
  pageChoices.length = 0;
  choices.replaceChildren();
  field("page-files").hidden = true;
  const links = source.downloads ?? [];
  if (links.length) {
    download.value = "";
    field("page-files").hidden = false;
    links.forEach((value, index) => {
      const url = address(value);
      if (!url) return;
      const hint = source.fileHints?.[index];
      const title = [hint?.name || filename(url), hint?.size, url.host].filter(Boolean).join(" · ");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = links.length === 1;
      const label = document.createElement("label");
      const name = document.createElement("span");
      name.textContent = title;
      label.append(check, name);
      choices.append(label);
      pageChoices.push({ check, choice: { source: url, label: title, filename: hint?.name } });
    });
  }
  showFiles(!selectedFiles().length);
  details.open = !field("model-name").value.trim();
  displayImage(source.thumbnail);
  refreshReview();
}
const form = document.getElementById("capture-form")!;
form.addEventListener("input", event => {
  if (event.target === local && local.files?.length) download.value = "";
  if (local.files?.length || download.value) {
    for (const row of pageChoices) row.check.checked = false;
  }
  refreshReview();
});
form.addEventListener("invalid", event => {
  if (details.contains(event.target as Node)) details.open = true;
  else showFiles(true);
}, true);
