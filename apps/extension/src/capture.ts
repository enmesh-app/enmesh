import { projectKey, USAGE_RIGHTS_OPTIONS, CompleteCaptureSchema } from "@enmesh/shared";
import { browser, hostPermission, webUrl, type SourcePage } from "./browser.js";
import {
  saveGuideSource,
  completeCapture,
  createUpload,
  downloadFile,
  hubOrigin,
  MAX_COVER_BYTES,
  MAX_MODEL_BYTES,
  pair,
  suggestCaptureMetadata,
  uploadChunks,
  uploadId,
  type Connection,
  type Upload,
} from "./client.js";
import { inferCaptureLicense } from "./extractors/licensing.js";
import "./capture.css";

const connectionsKey = "connections";
const selectionKey = "selectedWorkspace";
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => byId<HTMLInputElement>(id);
const pairForm = byId<HTMLFormElement>("pair-form");
const captureForm = byId<HTMLFormElement>("capture-form");
const workspace = byId<HTMLSelectElement>("workspace");
const rights = byId<HTMLSelectElement>("rights");
const result = byId<HTMLAnchorElement>("result");
const pairButton = byId<HTMLButtonElement>("pair");
const forgetButton = byId<HTMLButtonElement>("forget-workspace");
const addButton = byId<HTMLButtonElement>("add-workspace");
let connections: Connection[] = [];
let busy = false;
let sourceCandidates: SourcePage["candidates"];
let pending:
  | { fingerprint: string; model?: Upload; cover?: Upload; modelSent?: boolean; coverSent?: boolean }
  | undefined;

function setStatus(id: string, message: string, isError = false) {
  const element = byId(id);
  element.textContent = message;
  element.dataset.error = String(isError);
}

let guide: SourcePage["guide"];
const picker = byId<HTMLSelectElement>("guide-section");
const target = input("guide-target");
const saveGuide = byId<HTMLButtonElement>("save-guide");
const targetKey = (workspaceId: string, url: string) => "guide|" + workspaceId + "|" + projectKey(url);
async function showGuide() {
  byId("guide-panel").hidden = !guide || !workspace.value;
  target.value = "";
  setStatus("guide-status", "");
  if (!guide || !workspace.value) return;
  const key = targetKey(workspace.value, guide.url);
  const saved = (await browser.storage.local.get(key))[key];
  if (key === targetKey(workspace.value, guide.url) && typeof saved === "string" && !target.value) {
    target.value = saved;
  }
}
saveGuide.addEventListener("click", async () => {
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  if (!connection || !guide || busy) return;
  const id = target.value.trim();
  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    setStatus("guide-status", "Enter the Model Set ID from the build guide.", true);
    return;
  }
  busy = picker.disabled = saveGuide.disabled = target.disabled = workspace.disabled = forgetButton.disabled = addButton.disabled = true;
  try {
    const saved = await saveGuideSource(connection, id, guide);
    setStatus("guide-status", saved.status === "saved" ? "Section saved in Hub." : "Hub already has this section.");
    await browser.storage.local.set({ [targetKey(workspace.value, guide.url)]: id }).catch(() => {});
  } catch (error) {
    setStatus("guide-status", errorText(error) + " Check the project and workspace.", true);
  } finally {
    busy = picker.disabled = saveGuide.disabled = target.disabled = workspace.disabled = forgetButton.disabled = addButton.disabled = false;
  }
});

function render(selection?: string) {
  workspace.replaceChildren(
    ...connections.map((connection) => {
      const key = connectionId(connection);
      return new Option(`${connection.workspaceName} · ${new URL(connection.hub).host}`, key);
    }),
  );
  if (selection && connections.some((connection) => connectionId(connection) === selection))
    workspace.value = selection;
  const paired = connections.length > 0;
  byId("workspace-panel").hidden = !paired;
  captureForm.hidden = !paired;
  void showGuide();
  pairForm.hidden = paired;
  byId("cancel-pair").hidden = !paired;
}

function connectionId(connection: Connection) {
  return `${connection.hub}|${connection.workspaceId}`;
}

async function allowOrigins(urls: URL[]) {
  const origins = [...new Set(urls.map(hostPermission))];
  if (origins.length && !(await browser.permissions.request({ origins }))) {
    throw new Error("Grant access to the selected host to continue.");
  }
}

function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "The connection failed. Check the address and try again.";
}

const suggestButton = byId<HTMLButtonElement>("suggest-metadata");
const nameField = input("model-name");
const creatorField = input("creator");
const editedFields = new Set<HTMLInputElement>();
for (const field of [nameField, creatorField]) {
  field.addEventListener("input", () => editedFields.add(field));
}
suggestButton.addEventListener("click", async () => {
  const connection = connections.find((candidate) => connectionId(candidate) === workspace.value);
  if (!connection || !sourceCandidates || busy) return;
  suggestButton.disabled = true;
  setStatus("suggestion-status", "Checking page candidates…");
  try {
    const suggestion = await suggestCaptureMetadata(connection, sourceCandidates);
    if (busy || workspace.value !== connectionId(connection)) {
      setStatus("suggestion-status", "");
      return;
    }
    if (!suggestion.enabled) {
      setStatus("suggestion-status", "Jev suggestions are disabled in Hub.");
      return;
    }
    const suggestions = [[nameField, suggestion.title], [creatorField, suggestion.creator]] as const;
    let applied = false;
    for (const [field, value] of suggestions) {
      if (!value || editedFields.has(field)) continue;
      applied = true;
      field.value = value;
    }
    setStatus("suggestion-status", applied
      ? "Review the suggested details before capture."
      : "Jev did not change any fields. You can enter details manually.");
  } catch {
    setStatus("suggestion-status", "Suggestions are unavailable. You can still enter details and capture the model.", true);
  } finally {
    suggestButton.disabled = false;
  }
});

pairForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  pairButton.disabled = true;
  try {
    const hub = hubOrigin(input("hub").value);
    const key = input("key").value.trim();
    await allowOrigins([new URL(hub)]);
    const connection = await pair(hub, key);
    const id = connectionId(connection);
    connections = [...connections.filter((previous) => connectionId(previous) !== id), connection];
    await browser.storage.local.set({ [connectionsKey]: connections, [selectionKey]: id });
    pairForm.reset();
    render(id);
    setStatus("capture-status", `Paired with ${connection.workspaceName}.`);
    setStatus("pair-status", "");
  } catch (error) {
    setStatus("pair-status", errorText(error), true);
  } finally {
    pairButton.disabled = false;
  }
});

addButton.addEventListener("click", () => {
  pairForm.hidden = false;
  input("hub").focus();
});
byId("cancel-pair").addEventListener("click", () => {
  pairForm.reset();
  pairForm.hidden = true;
});
workspace.addEventListener("change", () => {
  result.hidden = true;
  void showGuide();
  void browser.storage.local.set({ [selectionKey]: workspace.value });
});
forgetButton.addEventListener("click", async () => {
  if (busy) return;
  connections = connections.filter((connection) => connectionId(connection) !== workspace.value);
  await browser.storage.local.set({ [connectionsKey]: connections, [selectionKey]: "" });
  pending = undefined;
  result.hidden = true;
  render();
});

function safeSource(value: string) {
  if (!value) return undefined;
  const url = webUrl(value.trim());
  url.search = "";
  url.hash = "";
  return url.href;
}

captureForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const connection = connections.find((candidate) => connectionId(candidate) === workspace.value);
  if (!connection) return;
  busy = true;
  const fieldset = captureForm.querySelector("fieldset")!;
  result.hidden = true;
  fieldset.disabled = true;
  workspace.disabled = forgetButton.disabled = addButton.disabled = true;
  try {
    const local = input("local-file").files?.item(0);
    const url = !local && input("download").value.trim() ? webUrl(input("download").value.trim()) : null;
    if (!local && !url) throw new Error("Enter a download URL or select a local model.");
    const coverUrl = input("cover").value.trim() ? webUrl(input("cover").value.trim()) : null;
    await allowOrigins([...(url ? [url] : []), ...(coverUrl ? [coverUrl] : [])]);
    const filename = input("filename").value.trim() || undefined;
    const fingerprint = JSON.stringify([
      connectionId(connection),
      url?.href,
      filename,
      local?.name,
      local?.lastModified,
      local?.size,
      coverUrl?.href,
    ]);
    if (pending?.fingerprint !== fingerprint) pending = { fingerprint };
    const session = pending;
    if (!session.model) {
      setStatus("capture-status", local ? "Preparing model…" : "Downloading model…");
      const file = local
        ? filename
          ? new File([local], filename, { type: local.type })
          : local
        : await downloadFile(url!, MAX_MODEL_BYTES, filename);
      session.model = await createUpload(connection, file);
    }
    if (!session.modelSent) {
      await uploadChunks(connection, session.model, (sent) =>
        setStatus(
          "capture-status",
          `Uploading model… ${Math.round((100 * sent) / session.model!.file.size)}%`,
        ),
      );
      session.modelSent = true;
    }
    if (coverUrl && !session.coverSent) {
      setStatus("capture-status", "Uploading cover image…");
      session.cover ??= await createUpload(
        connection,
        await downloadFile(coverUrl, MAX_COVER_BYTES, "cover.png"),
      );
      await uploadChunks(connection, session.cover, () => {});
      session.coverSent = true;
    }
    const parsed = CompleteCaptureSchema.safeParse({
      uploadId: uploadId(session.model),
      coverUploadId: session.cover ? uploadId(session.cover) : undefined,
      name: input("model-name").value,
      creatorName: input("creator").value.trim() || undefined,
      sourceUrl: safeSource(input("source-url").value) ?? (url ? safeSource(url.href) : undefined),
      usageRights: rights.value,
      rightsHolder: input("rights-holder").value.trim() || undefined,
      licenseSpdx: input("license").value.trim() || "UNKNOWN",
    });
    if (!parsed.success) throw new Error("Check the source and rights fields.");
    setStatus("capture-status", "Creating Model Set…");
    const modelSetId = await completeCapture(connection, parsed.data);
    const modelUrl = new URL(`/models/${modelSetId}`, connection.hub);
    modelUrl.searchParams.set("org_id", connection.workspaceId);
    result.href = modelUrl.href;
    result.hidden = false;
    pending = undefined;
    setStatus("capture-status", "Model saved to Managed Inbox.");
    if (projectKey(parsed.data.sourceUrl) && parsed.data.sourceUrl) {
      if (projectKey(guide?.url) === projectKey(parsed.data.sourceUrl)) target.value = modelSetId;
      await browser.storage.local.set({ [targetKey(workspace.value, parsed.data.sourceUrl)]: modelSetId }).catch(() => {});
    }
  } catch (error) {
    setStatus("capture-status", errorText(error), true);
  } finally {
    busy = false;
    fieldset.disabled = false;
    workspace.disabled = forgetButton.disabled = addButton.disabled = false;
  }
});

async function initialize() {
  await browser.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
  rights.replaceChildren(
    ...USAGE_RIGHTS_OPTIONS.map((option) => new Option(option.label, option.value)),
  );
  rights.value = "unverified";
  const saved = await browser.storage.local.get(connectionsKey);
  if (Array.isArray(saved[connectionsKey])) connections = saved[connectionsKey] as Connection[];
  const selected = (await browser.storage.local.get(selectionKey))[selectionKey];
  render(typeof selected === "string" ? selected : undefined);
  const id = location.hash.slice(1);
  if (!/^[a-f0-9-]{36}$/i.test(id)) return;
  const source = (await browser.storage.session.get(id))[id] as SourcePage | undefined;
  await browser.storage.session.remove(id);
  if (!source) return;
  const pages = source.sections ?? (source.guide ? [source.guide] : []);
  function preview(index: number) {
    guide = pages[index];
    if (!guide) return;
    setStatus("guide-status", "");
    byId("guide-summary").textContent = guide.section + " · " + guide.coverage + " · " + guide.items.length + " entries";
    byId("guide-preview").replaceChildren(...guide.items.map(item => {
      const row = document.createElement("li");
      row.textContent = ("folder" in item && item.folder ? item.folder + "/" : "") + item.text +
        (item.kind === "profile" ? " · " + item.authorRole + (item.plateCount ? " · Plates: " + item.plateCount : "") : "") +
        (item.kind === "reply" && item.reviewContext ? (item.question ? " (Question for context: " + item.question + ")" : " (Context unclear)") : "");
      return row;
    }));
  }
  if (pages.length) {
    byId("guide-picker").hidden = pages.length < 2;
    picker.replaceChildren(...pages.map(page => new Option(page.section, page.section)));
    picker.addEventListener("change", () => preview(picker.selectedIndex));
    preview(0);
    void showGuide();
  }
  sourceCandidates = source.candidates;
  input("model-name").value = (source.title ?? "").slice(0, 200);
  input("source-url").value = source.url ?? "";
  input("creator").value = (source.creator ?? "").slice(0, 160);
  input("cover").value = source.cover ?? "";
  input("download").value = source.download ?? "";
  byId("page-download-hint").hidden = !source.usesPageDownload || Boolean(source.download);
  byId("download-options").replaceChildren(
    ...(source.downloads ?? []).map((url) => new Option(url, url)),
  );
  const license = inferCaptureLicense(source.licenses ?? []);
  rights.value = license.usageRights;
  if (license.licenseSpdx !== "UNKNOWN") input("license").value = license.licenseSpdx;
  const tierLabels = source.merchantLabels ?? [];
  byId("merchant-labels").replaceChildren(...tierLabels.map((label) => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));
  byId("merchant-evidence").hidden = tierLabels.length === 0;
  byId("metadata-tools").hidden = !sourceCandidates ||
    !(sourceCandidates.titles.length || sourceCandidates.creators.length);
}

void initialize().catch((error) => setStatus("pair-status", errorText(error), true));
