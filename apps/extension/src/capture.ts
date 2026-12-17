import { projectKey, USAGE_RIGHTS_OPTIONS, CaptureMetadataSchema } from "@enmesh/shared";
import { browser, hostPermission, webUrl, type SourcePage } from "./browser.js";
import {
  saveGuideSource,
  findProjects,
  hubOrigin,
  pair,
  suggestCaptureMetadata,
  type Connection,
} from "./client.js";
import { inferCaptureLicense } from "./extractors/licensing.js";
import { errorText, requiredOrigins, transferFiles, type Batch } from "./transfers.js";
import { refreshReview, selectedFiles, showFiles, startReview } from "./review.js";
import { browsePatreon, linkedRelease } from "./patreon-review.js";
import type { PatreonPost } from "./extractors/patreon.js";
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
let pending: Batch | undefined;
let patreon: ReturnType<typeof browsePatreon> | undefined;
let currentPost: PatreonPost | undefined;
const submit = byId<HTMLButtonElement>("capture-button");
const edit = byId<HTMLButtonElement>("start-over");
const fieldset = captureForm.querySelector("fieldset")!;
const sourceField = input("source-url");
const chooseProject = byId<HTMLDetailsElement>("choose-project");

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
  byId("selected-project").textContent = id ? "Save to " + (name || id) : "New Model Set";
  byId("new-project").hidden = !id;
  byId("cover-option").hidden = !!id || !input("cover").value;
  if (name) chooseProject.open = false;
}
byId("new-project").addEventListener("click", () => {
  query.value = "";
  chooseProject.open = false;
  selectProject("");
});
sourceField.addEventListener("input", () => { void showGuide(); });
input("cover").addEventListener("input", () => {
  byId("cover-option").hidden = !!target.value || !input("cover").value;
  input("include-cover").checked = !!input("cover").value;
});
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
  const project = projectKey(sourceField.value);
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
        submit.focus();
      });
      matches.append(button);
    }
  } catch {
    if (request === generation) setStatus("search-status", "Search unavailable. Use the ID from the Hub guide.", true);
  }
});
async function showGuide() {
  if (patreon) return;
  const project = projectKey(sourceField.value);
  byId("guide-panel").hidden = !guide || !workspace.value || projectKey(guide.url) !== project;
  chooseProject.hidden = !project;
  chooseProject.open = false;
  selectProject("");
  query.value = "";
  byId<HTMLDetailsElement>("manual-target").open = false;
  if (!project || !workspace.value) return;
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  byId("search-fields").hidden = !connection?.canFindCaptureProjects;
  byId("project-help").textContent = !connection?.canFindCaptureProjects
    ? "Capture a model first. For search, pair a Capture key with project search."
    : "Hub only shows Model Sets from this source project.";
  const key = targetKey(workspace.value, sourceField.value);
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
  resetTransfer();
  patreon?.workspace(connections.find(candidate => connectionId(candidate) === workspace.value));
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
    if (busy || pending || workspace.value !== connectionId(connection)) {
      setStatus("suggestion-status", "");
      return;
    }
    if (!suggestion.enabled) {
      setStatus("suggestion-status", "Metadata suggestions are disabled in Hub.");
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
      : "No fields changed. You can enter details manually.");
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
  resetTransfer();
  patreon?.workspace(connections.find(candidate => connectionId(candidate) === workspace.value));
  void showGuide();
  void browser.storage.local.set({ [selectionKey]: workspace.value });
});
forgetButton.addEventListener("click", async () => {
  if (busy) return;
  connections = connections.filter((connection) => connectionId(connection) !== workspace.value);
  await browser.storage.local.set({ [connectionsKey]: connections, [selectionKey]: "" });
  render();
});

function safeSource(value: string) {
  if (!value) return undefined;
  const url = webUrl(value.trim());
  url.search = "";
  url.hash = "";
  return url.href;
}

function resetTransfer() {
  pending = undefined;
  result.hidden = edit.hidden = true;
  fieldset.disabled = submit.disabled = false;
  setStatus("capture-status", "");
  refreshReview();
}
edit.addEventListener("click", () => {
  resetTransfer();
  showFiles(true);
});

function prepareBatch(connection: Connection): Batch {
  if (patreon && (!currentPost || currentPost.locked)) throw new Error("Choose an accessible Patreon post.");
  const files = selectedFiles().map(choice => ({ ...choice }));
  if (!files.length) {
    showFiles(true);
    throw new Error(patreon ? "Choose an attachment or a local file."
      : "Choose a page file, a local file or a download URL.");
  }
  const single = files.length === 1 ? files[0]!.source : undefined;
  const sourceUrl = currentPost?.url ?? safeSource(sourceField.value) ??
    (single instanceof URL ? safeSource(single.href) : undefined);
  const modelSetId = target.value.trim() || undefined;
  // Validate all metadata before requesting site access or starting a transfer.
  const parsed = CaptureMetadataSchema.safeParse({
    modelSetId, sourceUrl,
    patreonPostDate: currentPost ? input("patreon-date").value || undefined : undefined,
    linkedModelSetId: currentPost ? linkedRelease(connection) : undefined,
    batchId: !modelSetId && files.length > 1 ? crypto.randomUUID() : undefined,
    name: input("model-name").value,
    creatorName: input("creator").value.trim() || undefined,
    usageRights: rights.value,
    rightsHolder: input("rights-holder").value.trim() || undefined,
    licenseSpdx: input("license").value.trim() || "UNKNOWN",
  });
  if (!parsed.success || (modelSetId && !projectKey(sourceUrl))) {
    throw new Error("Check the destination, model name, source and rights.");
  }
  const cover = !modelSetId && input("include-cover").checked && input("cover").value.trim()
    ? webUrl(input("cover").value.trim()) : undefined;
  return { files, metadata: parsed.data, cover, destination: modelSetId };
}

captureForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy || submit.disabled) return;
  const connection = connections.find(candidate => connectionId(candidate) === workspace.value);
  if (!connection) return;
  busy = true;
  resetMatches();
  fieldset.disabled = submit.disabled = edit.disabled = pairButton.disabled = true;
  workspace.disabled = forgetButton.disabled = addButton.disabled = manage.disabled = true;
  try {
    const batch = pending ?? prepareBatch(connection);
    patreon?.busy(true);
    await allowOrigins(requiredOrigins(batch));
    pending = batch;
    showFiles(false);
    const list = byId("transfer-list");
    list.hidden = false;
    for (const [index, file] of batch.files.entries()) {
      if (!file.saved) list.children[index]!.querySelector("strong")!.textContent = "Waiting";
    }
    setStatus("capture-status", "Keep this tab open until the transfer finishes.");
    await transferFiles(connection, batch, (file, message) => {
      const status = list.children[batch.files.indexOf(file)]!.querySelector("strong")!;
      status.textContent = message;
      status.dataset.error = String(!!file.failed);
    });
    const failed = batch.files.filter(file => !file.saved).length;
    const count = batch.files.length;
    setStatus("capture-status", failed ? `${count - failed} of ${count} saved. Retry the failed files.`
      : count === 1 ? "Model saved to Managed Inbox." : `${count} files in one Model Set.`, failed > 0);
    if (batch.destination && failed < count) {
      const modelUrl = new URL(`/models/${batch.destination}`, connection.hub);
      modelUrl.searchParams.set("org_id", connection.workspaceId);
      result.href = modelUrl.href;
      result.hidden = false;
      const { sourceUrl, name } = batch.metadata;
      if (patreon) {
        patreon.saved(batch.destination, name, batch.metadata.linkedModelSetId);
      } else if (sourceUrl && projectKey(sourceUrl)) {
        const saved = { id: batch.destination, name: projectName || name };
        selectProject(saved.id, saved.name);
        await browser.storage.local.set({ [targetKey(workspace.value, sourceUrl)]: saved }).catch(() => {});
      }
    }
  } catch (error) {
    setStatus("capture-status", errorText(error), true);
  } finally {
    busy = false;
    patreon?.busy(false);
    fieldset.disabled = !!pending;
    edit.hidden = !pending;
    pairButton.disabled = edit.disabled = workspace.disabled = forgetButton.disabled = addButton.disabled = manage.disabled = false;
    const remaining = pending?.files.filter(file => !file.saved).length;
    submit.disabled = remaining === 0;
    if (remaining !== undefined) submit.textContent = remaining ? `Retry failed (${remaining})` : "Saved";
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
  if (source.patreon) {
    patreon = browsePatreon(source.patreon, reviewPost);
    patreon.workspace(connections.find(candidate => connectionId(candidate) === workspace.value));
    return;
  }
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
  }
  showSource(source);
}

function reviewPost(post?: PatreonPost) {
  currentPost = post;
  resetMatches();
  captureForm.hidden = !workspace.value || !post || post.locked;
  captureForm.reset();
  resetTransfer();
  byId("destination").hidden = true;
  byId("patreon-details").hidden = false;
  byId("download-label").hidden = true;
  sourceField.readOnly = true;
  input("patreon-date").value = post?.date ?? "";
  // Clear the prior post's choices, rights and staged transfer on every switch.
  showSource(post && !post.locked ? {
    title: post.title, creator: post.creator, url: post.url,
    downloads: post.files.map(file => file.url),
    fileHints: post.files.map(({ name, size }) => ({ name, size })),
    licenses: post.licenses, merchantLabels: post.merchantLabels,
  } : {});
}

function showSource(source: SourcePage) {
  sourceCandidates = source.candidates;
  input("model-name").value = (source.title ?? "").slice(0, 200);
  sourceField.value = source.url ?? guide?.url ?? "";
  input("creator").value = (source.creator ?? "").slice(0, 160);
  input("cover").value = source.cover ?? "";
  input("download").value = source.download ?? "";
  byId("page-download-hint").hidden = !source.usesPageDownload || Boolean(source.download);
  void showGuide();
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
