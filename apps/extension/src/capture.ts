import { projectKey, USAGE_RIGHTS_OPTIONS, CompleteCaptureSchema } from "@enmesh/shared";
import { browser, hostPermission, webUrl, type SourcePage } from "./browser.js";
import {
  saveGuideSource,
  findProjects,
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
import { refreshReview, showFiles, startReview } from "./review.js";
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
const manage = byId<HTMLButtonElement>("manage");
const search = byId<HTMLFormElement>("project-search");
const matches = byId("matches");
const query = input("project-query");
let generation = 0;
let projectName = "";
function selectProject(id: string, name = "") {
  generation++;
  target.value = id;
  projectName = name;
  matches.replaceChildren();
  setStatus("search-status", "");
  setStatus("guide-status", "");
  byId("selected-project").textContent = id ? "Save to " + (name || "the selected Model Set") : "Choose a project";
}
target.addEventListener("input", () => selectProject(target.value));
function resetMatches() {
  generation++;
  matches.replaceChildren();
  setStatus("search-status", "");
}
query.addEventListener("input", () => { if (!busy) selectProject(""); });
search.addEventListener("submit", async event => {
  event.preventDefault();
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  const project = projectKey(guide?.url);
  if (!connection?.canFindCaptureProjects || !project || busy) return;
  selectProject("");
  const request = generation;
  setStatus("search-status", "Searching Hub…");
  try {
    const { items, more } = await findProjects(connection, project, query.value.trim());
    if (generation !== request) return;
    setStatus("search-status", more ? "Showing 20 results. Enter more of the name." :
      items.length ? "Select a Model Set." : "No match. Try another name or capture the model first.");
    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = items.some(other => other.id !== item.id && other.name === item.name)
        ? item.name + " · " + item.id.slice(0, 8) : item.name;
      button.addEventListener("click", () => {
        if (generation !== request || busy) return;
        query.value = "";
        selectProject(item.id, button.textContent!);
        saveGuide.focus();
      });
      matches.append(button);
    }
  } catch {
    if (request === generation) setStatus("search-status", "Search unavailable. Use the ID from the Hub guide.", true);
  }
});
async function showGuide() {
  byId("guide-panel").hidden = !guide || !workspace.value;
  selectProject("");
  query.value = "";
  byId<HTMLDetailsElement>("manual-target").open = false;
  if (!guide || !workspace.value) return;
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  search.hidden = !connection?.canFindCaptureProjects;
  byId("project-help").textContent = search.hidden
    ? "Capture a model first. For search, pair a Capture key with project search."
    : "Hub only shows Model Sets from this source project.";
  const key = targetKey(workspace.value, guide.url);
  const request = generation;
  const saved = (await browser.storage.local.get(key))[key];
  if (request !== generation) return;
  if (typeof saved === "string") selectProject(saved, "the last saved project");
  else if (saved && typeof saved === "object" && "id" in saved && typeof saved.id === "string") {
    selectProject(saved.id, "name" in saved && typeof saved.name === "string" ? saved.name : "");
  }
}
saveGuide.addEventListener("click", async () => {
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  if (!connection || !guide || busy) return;
  const id = target.value.trim();
  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    setStatus("guide-status", "Select a project or capture the model first.", true);
    return;
  }
  resetMatches();
  busy = picker.disabled = saveGuide.disabled = target.disabled = workspace.disabled = forgetButton.disabled = addButton.disabled = true;
  try {
    const saved = await saveGuideSource(connection, id, guide);
    setStatus("guide-status", saved.status === "saved" ? "Section saved in Hub." : "Hub already has this section.");
    await browser.storage.local.set({ [targetKey(workspace.value, guide.url)]: { id, name: projectName } }).catch(() => {});
  } catch (error) {
    setStatus("guide-status", errorText(error) + " Check the project and workspace.", true);
  } finally {
    busy = picker.disabled = saveGuide.disabled = target.disabled = workspace.disabled = forgetButton.disabled = addButton.disabled = false;
  }
});

function showManagement(open: boolean) {
  manage.setAttribute("aria-expanded", String(open));
  const current = connections.find(candidate => connectionId(candidate) === workspace.value);
  manage.hidden = !current;
  manage.title = current?.hub || "";
  byId("workspace-name").textContent = current ? current.workspaceName + " · " + new URL(current.hub).host : "";
  byId("connection").hidden = !!current && !open;
  byId("workspace-panel").hidden = !current || !open;
  if (current && !open) {
    pairForm.reset();
    pairForm.hidden = true;
  }
}
manage.addEventListener("click", () => showManagement(byId("workspace-panel").hidden));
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
  showManagement(false);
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
    refreshReview();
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
  if (busy) return;
  busy = workspace.disabled = manage.disabled = pairButton.disabled = forgetButton.disabled = true;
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
    busy = workspace.disabled = manage.disabled = pairButton.disabled = forgetButton.disabled = false;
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
  showManagement(false);
  setStatus("capture-status", "");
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
  resetMatches();
  const fieldset = captureForm.querySelector("fieldset")!;
  result.hidden = true;
  fieldset.disabled = true;
  workspace.disabled = forgetButton.disabled = addButton.disabled = true;
  try {
    const local = input("local-file").files?.item(0);
    const url = !local && input("download").value.trim() ? webUrl(input("download").value.trim()) : null;
    if (!local && !url) {
      showFiles(true);
      throw new Error("Enter a download URL or select a local model.");
    }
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
      if (projectKey(guide?.url) === projectKey(parsed.data.sourceUrl)) selectProject(modelSetId, parsed.data.name);
      await browser.storage.local.set({ [targetKey(workspace.value, parsed.data.sourceUrl)]: { id: modelSetId, name: parsed.data.name } }).catch(() => {});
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
  const valid = /^[a-f0-9-]{36}$/i.test(id);
  const source = (valid ? (await browser.storage.session.get(id))[id] : undefined) as SourcePage | undefined;
  if (valid) await browser.storage.session.remove(id);
  if (!source) return startReview({});
  const pages = source.sections ?? (source.guide ? [source.guide] : []);
  function preview(index: number) {
    guide = pages[index];
    if (!guide) return;
    setStatus("guide-status", "");
    const count = guide.items.length;
    byId("guide-summary").textContent = [guide.section, guide.coverage, count + (count === 1 ? " entry" : " entries")].join(" · ");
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
  startReview(source);
  byId("metadata-tools").hidden = !sourceCandidates ||
    !(sourceCandidates.titles.length || sourceCandidates.creators.length);
}

void initialize().catch((error) => setStatus("pair-status", errorText(error), true));
