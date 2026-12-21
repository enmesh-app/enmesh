import type {
  PlateBoard, PlatePlan, PlateSuccess, LayoutMatch, PlateEvidence, PlateSetup,
  EditPrinters, WorkshopJob, WorkshopBuild, WorkshopPreferences, WorkshopSnapshot, ReviewPrinterJob,
  HardwareChange, HardwareDirectory, InventoryKind,
  RelinkChoice, RelinkHistory, RelinkMapping, RelinkPage,
  WorkshopDirectory, WorkshopSelection,
  ProjectData, ImportBatch, ImportPreview, ImportApply, ImportMatch, PrintventoryRecord,
  Outcome, QueueBuild, Attempt, RecordMaterials,
  AcceptStudioReview, Build, CopyBuild,
  GcodePreview,
  GcodeRevision,
  LinkGcode,
  DispatchPrint, JobCommand, PrinterCheck, PrinterGrants,
  ResolveDispatch,
  PrinterDirectory,
  PrinterInput,
  PrinterStatus,
  PrinterSummary,
  CreatePrintQueueItem,
  CreatePrintRun,
  FilamentInput, MoveSpool, UpdateFilament, SpoolLocation, StockReservation,
  PrintBatchInput,
  PrintQueueStatus,
  PrintStats,
  UpdatePrintQueueItem,
  UpdatePrintRun,
  ResolveDuplicate,
  DuplicateThumbnailMatch,
  DuplicateThumbnailPair,
  BulkFileEdit,
  CreateCollectionInput,
  SearchQueryAST,
  CommercialMembershipStatus,
  CreateCreatorInput,
  CreatorComparison,
  CreatorLink,
  CreatorPair,
  CreateIntegrationInput,
  CreateModelSetInput,
  CreateStorageSourceInput,
  DimensionsMm,
  ExtractedMeta,
  IntegrationKind,
  LiveEvent,
  LicenseDocument,
  LicenseReview,
  PackRoleChanges,
  PackRoleMember,
  PackRolePage,
  PrintbuddyHandoffResponse,
  SetupInitRequest,
  SlicerId,
  SlicerTokenResponse,
  ProjectSlicer,
  PreparedProject,
  StorageSourceKind,
  UpdateCreatorInput,
  UpdateIntegrationInput,
  UpdateProfileInput,
  UpdateUserPreferencesInput,
  UpdateWorkspaceSettingsInput,
  UsageRightsStatus,
  UserPreferences,
  WorkspaceSettings,
  WorkspaceKeyProvider,
  WorkspaceProviderKeyStatus,
  WorkspaceProviderKeyTest,
} from "@enmesh/shared";

let activeOrgId: string | null = null;

export function setActiveOrgId(orgId: string | null) {
  activeOrgId = orgId;
}

export function getActiveOrgId(): string | null {
  return activeOrgId;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (activeOrgId && !headers.has("X-Enmesh-Org-Id")) {
    headers.set("X-Enmesh-Org-Id", activeOrgId);
  }
  if (!(init.body instanceof FormData || init.body instanceof Blob) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    const payload = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, payload.error ?? payload.message ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

export interface SetupStatus {
  initialized: boolean;
  trustedProxyHeaders: boolean;
  allowedLibraryRoots: string[];
  companionUrls: { studio?: string; printbuddy?: string };
}

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  isPersonal: boolean;
  role: string;
}

export interface AuthMeResponse {
  user: {
    id: string;
    email: string;
    name: string;
    isInstanceAdmin: boolean;
    authMethod: string;
  };
  activeOrgId: string;
  activeOrgRole: string;
  organizations: OrgSummary[];
  companionUrls: { studio?: string; printbuddy?: string };
}

export interface ProfileResponse {
  user: {
    id: string;
    name: string;
    email: string;
    image: string | null;
    bio: string | null;
    isInstanceAdmin: boolean;
    authMethod: string;
    createdAt: string;
  };
  preferences: UserPreferences;
}

export interface WorkspaceSettingsResponse {
  workspace: {
    id: string;
    name: string;
    slug: string;
    isPersonal: boolean;
    createdAt: string;
  };
  role: string;
  settings: WorkspaceSettings;
  aiApiKeyConfigured: boolean;
  members: {
    userId: string;
    name: string;
    email: string;
    role: string;
    joinedAt: string;
  }[];
}

export interface IntegrationDto {
  id: string;
  orgId: string;
  kind: IntegrationKind;
  name: string;
  baseUrl: string;
  enabled: boolean;
  apiKeyConfigured: boolean;
  configJson: Record<string, unknown>;
  createdAt: string;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface StorageSourceDto {
  id: string;
  orgId: string;
  name: string;
  kind: StorageSourceKind;
  isManagedInbox: boolean;
  configJson: Record<string, unknown>;
  lastScannedAt: string | null;
  fileCount: number;
  createdAt: string;
}

export interface FileEntryDto {
  nasSeenIn?: string | null;
  id: string;
  orgId: string;
  storageSourceId: string;
  parentArchiveId: string | null;
  relativePath: string;
  innerPath: string | null;
  filename: string;
  format: string;
  category: string;
  sizeBytes: number;
  sha256: string | null;
  dimensionsMm: DimensionsMm | null;
  plateCount: number | null;
  thumbnailKey: string | null;
  extractedMetaJson: ExtractedMeta;
  licenseSpdx: string;
  usageRights: UsageRightsStatus;
  rightsHolder: string | null;
  licenseGrantUrl: string | null;
  licenseExpiresAt: string | null;
  commercialPrintsAllowed: boolean | null;
  archivePreviewIds?: string[];
  createdAt: string;
}

export interface CreatorDto {
  id: string;
  name: string;
  websiteUrl: string | null;
  notes: string | null;
  commercialMembershipStatus: CommercialMembershipStatus;
  commercialTierName: string | null;
  commercialExpiresAt: string | null;
  commercialTermsUrl: string | null;
  createdAt: string;
}

export interface ModelSetDto {
  id: string;
  name: string;
  description: string | null;
  creatorId: string | null;
  creatorName: string | null;
  coverThumbnailKey: string | null;
  sourceUrl: string | null;
  patreonPostDate?: string | null;
  linkedModelSetId?: string | null;
  linkedModelSet?: { id: string; name: string } | null;
  linkedPatreonBonuses?: Array<{ id: string; name: string }>;
  licenseSpdx: string;
  usageRights: UsageRightsStatus;
  rightsHolder: string | null;
  licenseGrantUrl: string | null;
  licenseExpiresAt: string | null;
  commercialPrintsAllowed: boolean | null;
  attributionRequired: boolean;
  notes: string | null;
  itemCount: number;
  printStats?: PrintStats;
  tags: string[];
  updatedAt: string;
}

export type PrintTarget = { fileEntryId: string; modelSetId?: never } |
  { modelSetId: string; fileEntryId?: never };
export interface PrintBatchDto { id: string; name: string }
export interface FilamentDto extends Omit<FilamentInput, "remainingGrams"> {
  stockVersion?: string;
  location?: SpoolLocation | null;
  printerName?: string | null;
  stale?: boolean;
  reservations?: StockReservation[];
  inventoryProvider?: InventoryKind | null;
  spoolmanId?: number | null;
  spoolmanMissing?: boolean;
  id: string;
  remainingGrams: number | null;
}
export interface QueueItemDto {
  build?: WorkshopBuild;
  partial?: string | null;
  dispatchVersion: string;
  dispatchRecoverable: boolean;
  dispatchSha256: string | null;
  dispatchPrinterName: string | null;
  dispatchPrinterId: string | null;
  dispatchState: "sending" | "unknown" | "started" | null;
  dispatchAt: string | null;
  id: string;
  batchId: string | null;
  filamentId: string | null;
  fileEntryId: string | null;
  modelSetId: string | null;
  quantity: number;
  completedCount: number;
  status: PrintQueueStatus;
  notes: string | null;
  filename: string | null;
  modelName: string | null;
  filamentName: string | null;
  filamentColor: string | null;
  filamentMaterial: string | null;
}
export interface PrintRunDto {
  id: string;
  status: CreatePrintRun["status"];
  filamentId: string | null;
  filamentName: string | null;
  filamentGrams: number | null;
  durationSeconds: number | null;
  printerName: string | null;
  notes: string | null;
  createdAt: string;
}
export interface PlateFilamentDto {
  plateIndex: number;
  slotIndex: number;
  filamentId: string;
}

function workshopWrite(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", data?: object) {
  return apiFetch<{ id: string }>(`/api/v1/${path}`, { method, body: data ? JSON.stringify(data) : undefined });
}

export interface JobDto {
  id: string;
  jobType: string;
  lane: string;
  status: string;
  progress: number;
  progressMessage: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface DuplicateMember {
  nasSeenIn?: string | null;
  fileEntryId: string;
  filename: string;
  relativePath: string;
  innerPath: string | null;
  parentArchiveId: string | null;
  format: string;
  sourceKind: StorageSourceKind;
  sourceName: string;
  dimensionsMm: DimensionsMm | null;
  extractedMetaJson: ExtractedMeta;
  usageRights: UsageRightsStatus;
  rightsHolder: string | null;
  licenseSpdx: string;
  thumbnailKey: string | null;
}

export interface DuplicateGroup {
  id: string;
  matchStage: number;
  confidence: number;
  items: DuplicateMember[];
}

export const api = {
  hardware: (orgId: string) => apiFetch<HardwareDirectory>("/api/v1/hardware", {
    headers: { "X-Enmesh-Org-Id": orgId },
  }),
  changeHardware: (orgId: string, change: HardwareChange) => apiFetch<{ saved: true }>("/api/v1/hardware", {
    method: "POST", body: JSON.stringify(change), headers: { "X-Enmesh-Org-Id": orgId },
  }),
  previewRelink: (orgId: string, mapping: RelinkMapping) => apiFetch<RelinkPage>("/api/v1/relinks/preview", {
    method: "POST", headers: { "X-Enmesh-Org-Id": orgId }, body: JSON.stringify(mapping),
  }),
  applyRelink: (orgId: string, mapping: RelinkMapping, choices: RelinkChoice[]) =>
    apiFetch<{ linked: number }>("/api/v1/relinks/apply", {
      method: "POST", headers: { "X-Enmesh-Org-Id": orgId }, body: JSON.stringify({ mapping, choices }),
    }),
  relinkHistory: (orgId: string) => apiFetch<RelinkHistory[]>("/api/v1/relinks", {
    headers: { "X-Enmesh-Org-Id": orgId },
  }),
  undoRelink: (orgId: string, id: string) => apiFetch(`/api/v1/relinks/${id}`, {
    method: "DELETE", headers: { "X-Enmesh-Org-Id": orgId },
  }),
  workshopDirectory: (orgId: string) => apiFetch<WorkshopDirectory>("/api/v1/printventory/workshop", {
    headers: { "X-Enmesh-Org-Id": orgId },
  }),
  importWorkshop: (orgId: string, items: WorkshopSelection[]) =>
    apiFetch<{ added: number; skipped: number }>("/api/v1/printventory/workshop", {
      headers: { "X-Enmesh-Org-Id": orgId }, method: "POST", body: JSON.stringify(items),
    }),
  undoWorkshop: (orgId: string, id: string) =>
    apiFetch<{ removed: boolean }>(`/api/v1/printventory/workshop/${id}`, {
      headers: { "X-Enmesh-Org-Id": orgId }, method: "DELETE",
    }),
  previewPrintventory: (input: ImportPreview, orgId: string) =>
    apiFetch<ImportMatch[]>("/api/v1/printventory/preview", {
      method: "POST", body: JSON.stringify(input), headers: { "X-Enmesh-Org-Id": orgId },
    }),
  applyPrintventory: (input: ImportApply, orgId: string) =>
    apiFetch<{ added: number; skipped: number }>("/api/v1/printventory/apply", {
      method: "POST", body: JSON.stringify(input), headers: { "X-Enmesh-Org-Id": orgId },
    }),
  printventoryBatches: (orgId: string) =>
    apiFetch<ImportBatch[]>("/api/v1/printventory/batches", { headers: { "X-Enmesh-Org-Id": orgId } }),
  undoPrintventory: (id: string, orgId: string) =>
    apiFetch<{ removed: number }>(`/api/v1/printventory/batches/${id}`, {
      method: "DELETE", headers: { "X-Enmesh-Org-Id": orgId },
    }),
  duplicateReview: (offset: number) =>
    apiFetch<{ items: DuplicateGroup[]; total: number; thumbnailMatching: boolean }>(`/api/v1/duplicates?status=review&limit=1&offset=${offset}`),
  matchDuplicateThumbnails: (groupId: string, pair: DuplicateThumbnailPair) =>
    apiFetch<DuplicateThumbnailMatch>(`/api/v1/duplicates/${groupId}/thumbnail-match`, {
      method: "POST", body: JSON.stringify(pair),
    }),
  resolveDuplicate: (id: string, input: ResolveDuplicate) =>
    apiFetch(`/api/v1/duplicates/${id}/resolve`, { method: "POST", body: JSON.stringify(input) }),
  scanDuplicates: () => apiFetch("/api/v1/duplicates/scan?sync=true", { method: "POST" }),
  listDuplicateTrash: () => apiFetch<{items: { fileId: string; filename: string; path: string; state: "trashing" | "trashed" | "restoring" }[]}>("/api/v1/duplicates/trash"),
  recoverDuplicate: (id: string, operation: "restore" | "retry") =>
    apiFetch(`/api/v1/duplicates/trash/${id}/${operation}`, { method: "POST" }),
  getSetupStatus: () => apiFetch<SetupStatus>("/api/v1/setup/status"),
  initSetup: (data: SetupInitRequest) =>
    apiFetch("/api/v1/setup/init", { method: "POST", body: JSON.stringify(data) }),

  signInEmail: (email: string, password: string) =>
    apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    apiFetch("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: false }),
    }),
  signOut: () => apiFetch("/api/auth/sign-out", { method: "POST", body: "{}" }),
  getMe: () => apiFetch<AuthMeResponse>("/api/v1/auth/me"),

  // Profile & Preferences
  getProfile: () => apiFetch<ProfileResponse>("/api/v1/profile"),
  updateProfile: (patch: UpdateProfileInput) =>
    apiFetch<{ user: ProfileResponse["user"] }>("/api/v1/profile", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  updatePreferences: (patch: UpdateUserPreferencesInput) =>
    apiFetch<{ preferences: UserPreferences }>("/api/v1/profile/preferences", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  // Workspace Settings
  getWorkspaceSettings: () => apiFetch<WorkspaceSettingsResponse>("/api/v1/settings/workspace"),
  updateWorkspaceSettings: (patch: UpdateWorkspaceSettingsInput) =>
    apiFetch<Omit<WorkspaceSettingsResponse, "role" | "members">>("/api/v1/settings/workspace", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  workspaceProviderKeys: () => apiFetch<WorkspaceProviderKeyStatus>("/api/v1/settings/workspace/providers"),
  saveWorkspaceProviderKey: (provider: WorkspaceKeyProvider, apiKey: string) =>
    apiFetch<{ configured: true }>(`/api/v1/settings/workspace/providers/${provider}`, {
      method: "PUT", body: JSON.stringify({ apiKey }),
    }),
  removeWorkspaceProviderKey: (provider: WorkspaceKeyProvider) =>
    apiFetch<{ configured: false }>(`/api/v1/settings/workspace/providers/${provider}`, { method: "DELETE" }),
  testWorkspaceProviderKey: (provider: WorkspaceKeyProvider) =>
    apiFetch<WorkspaceProviderKeyTest>(`/api/v1/settings/workspace/providers/${provider}/test`, { method: "POST" }),
  indexWorkspaceSearch: (orgId: string, signal: AbortSignal) =>
    apiFetch<{ indexed: number; hasMore: boolean }>("/api/v1/settings/workspace/search-index", {
      method: "POST", headers: { "X-Enmesh-Org-Id": orgId }, signal,
    }),
  queueThumbnailCaptions: (orgId: string) =>
    apiFetch<{ queued: number }>("/api/v1/settings/workspace/thumbnail-captions", {
      method: "POST", headers: { "X-Enmesh-Org-Id": orgId },
    }),

  // Organizations
  createOrg: (name: string, slug: string) =>
    apiFetch<OrgSummary>("/api/v1/orgs", { method: "POST", body: JSON.stringify({ name, slug }) }),

  // API Keys
  listApiKeys: () => apiFetch<{ items: ApiKeyDto[] }>("/api/v1/api-keys"),
  createApiKey: (name: string, scopes: string[]) =>
    apiFetch<ApiKeyDto & { key: string }>("/api/v1/api-keys", {
      method: "POST",
      body: JSON.stringify({ name, scopes }),
    }),
  revokeApiKey: (id: string) => apiFetch(`/api/v1/api-keys/${id}`, { method: "DELETE" }),

  // Integrations
  listIntegrations: () => apiFetch<{ items: IntegrationDto[] }>("/api/v1/integrations"),
  createIntegration: (input: CreateIntegrationInput) =>
    apiFetch<IntegrationDto>("/api/v1/integrations", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateIntegration: (id: string, patch: UpdateIntegrationInput) =>
    apiFetch<IntegrationDto>(`/api/v1/integrations/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteIntegration: (id: string) => apiFetch(`/api/v1/integrations/${id}`, { method: "DELETE" }),
  testIntegration: (id: string) =>
    apiFetch<{ ok: boolean; status: number; latencyMs: number; probeUrl: string; message: string }>(
      `/api/v1/integrations/${id}/test`,
      { method: "POST" },
    ),

  // Storage
  listStorageSources: () => apiFetch<{ items: StorageSourceDto[] }>("/api/v1/storage-sources"),
  createStorageSource: (input: CreateStorageSourceInput) =>
    apiFetch("/api/v1/storage-sources", { method: "POST", body: JSON.stringify(input) }),
  triggerScan: (id: string) => apiFetch(`/api/v1/storage-sources/${id}/scan`, { method: "POST" }),
  uploadFile: (file: File, folder = "uploads") => {
    const form = new FormData();
    form.append("file", file);
    form.append("folder", folder);
    return apiFetch<{ fileEntry: FileEntryDto; job: JobDto }>("/api/v1/storage-sources/upload", {
      method: "POST",
      body: form,
    });
  },

  dispatchPrint: (printerId: string, input: DispatchPrint) =>
    apiFetch<{ started: true } | { uploaded: true }>(`/api/v1/printers/${printerId}/dispatch`, { method: "POST", body: JSON.stringify(input) }),
  resolveDispatch: (itemId: string, input: ResolveDispatch) =>
    apiFetch<{ id: string }>(`/api/v1/printers/dispatch/${itemId}/resolve`, { method: "POST", body: JSON.stringify(input) }),
  listPrinters: () => apiFetch<PrinterDirectory>("/api/v1/printers"),
  testPrinter: (input: PrinterInput) => apiFetch<PrinterStatus>("/api/v1/printers/test", {
    method: "POST", body: JSON.stringify(input),
  }),
  reconnectPrinter: (id: string, input: { version: string; confirmSamePrinter: true; connection: PrinterInput }) =>
    apiFetch<{ version: string }>(`/api/v1/printers/${id}/reconnect`, { method: "POST", body: JSON.stringify(input) }),
  setPrinterGrants: (id: string, input: { version: string; grants: PrinterGrants }) =>
    apiFetch<{ version: string }>(`/api/v1/printers/${id}/grants`, { method: "POST", body: JSON.stringify(input) }),
  checkPrinter: (id: string) => apiFetch<PrinterCheck>(`/api/v1/printers/${id}/check`),
  controlPrinter: (id: string, input: JobCommand) =>
    apiFetch<{ id: string }>(`/api/v1/printers/${id}/control`, { method: "POST", body: JSON.stringify(input) }),
  reconcilePrinter: (id: string, input: { requestId: string; version: string; checkedAt: string; confirm: true }) =>
    apiFetch<{ id: string }>(`/api/v1/printers/${id}/reconcile`, { method: "POST", body: JSON.stringify(input) }),
  workshop: () => apiFetch<WorkshopSnapshot>("/api/v1/workshop"),
  editPrinters: (input: EditPrinters) => apiFetch<{ updated: number }>("/api/v1/workshop/printers", {
    method: "PATCH", body: JSON.stringify(input),
  }),
  saveWorkshopViews: (input: WorkshopPreferences) => apiFetch<WorkshopPreferences>("/api/v1/workshop/views", {
    method: "PUT", body: JSON.stringify(input),
  }),
  printerJobs: (printerId: string, offset = 0) =>
    apiFetch<{ items: WorkshopJob[]; hasMore: boolean }>(`/api/v1/workshop/printers/${printerId}/jobs?offset=${offset}`),
  reviewPrinterJob: (jobId: string, input: ReviewPrinterJob) => apiFetch<{ id: string }>(
    `/api/v1/workshop/jobs/${jobId}/review`, { method: "POST", body: JSON.stringify(input) }),
  addPrinter: (input: PrinterInput) => apiFetch<PrinterSummary>("/api/v1/printers", {
    method: "POST", body: JSON.stringify(input),
  }),
  testFilaMan: (origin: string) => apiFetch<{ active: number }>("/api/v1/printers/test-filaman", {
    method: "POST", body: JSON.stringify({ origin }),
  }),
  syncInventory: (id: string) => apiFetch<{ synced: number }>(`/api/v1/printers/${id}/sync`, {
    method: "POST", body: "{}",
  }),
  removePrinter: (id: string) => apiFetch<{ id: string }>(`/api/v1/printers/${id}`, { method: "DELETE" }),
  printerStatus: (id: string, signal: AbortSignal) =>
    apiFetch<PrinterStatus>(`/api/v1/printers/${id}/status`, { signal }),
  plateBoard: () => apiFetch<PlateBoard>("/api/v1/plate-plans"),
  lastPlate: (sourceId: string, index: number) =>
    apiFetch<{ last: PlateSuccess | null }>(`/api/v1/plate-plans/last/${sourceId}/${index}`),
  savePlate: (queueId: string, version: string | null, plan: PlatePlan, review: PlateEvidence | null, layoutMatch?: LayoutMatch) =>
    apiFetch("/api/v1/plate-plans", { method: "PUT", body: JSON.stringify({ queueId, version, plan, review, layoutMatch }) }),
  changePlate: (id: string, version: string, action: "up" | "down" | "hold" | "resume" | "delete") =>
    apiFetch("/api/v1/plate-plans/order", { method: "POST", body: JSON.stringify({ id, version, action }) }),
  platePreset: (name: string, setup: PlateSetup | null) =>
    apiFetch("/api/v1/plate-plans/presets", { method: "PUT", body: JSON.stringify({ name, setup }) }),
  listPrintQueue: () => apiFetch<{ items: QueueItemDto[] }>("/api/v1/print-queue"),
  printQueueCsvUrl: (orgId: string, batch: string) => {
    const params = new URLSearchParams({ org_id: orgId });
    if (batch !== "all") params.set("batch", batch);
    return `/api/v1/print-queue/checklist.csv?${params}`;
  },
  addToPrintQueue: (input: CreatePrintQueueItem) => workshopWrite("print-queue", "POST", input),
  updatePrintQueueItem: (id: string, input: UpdatePrintQueueItem) =>
    workshopWrite(`print-queue/${id}`, "PATCH", input),
  deletePrintQueueItem: (id: string) => workshopWrite(`print-queue/${id}`, "DELETE"),
  listPrintBatches: () => apiFetch<{ items: PrintBatchDto[] }>("/api/v1/print-batches"),
  createPrintBatch: (input: PrintBatchInput) => workshopWrite("print-batches", "POST", input),
  updatePrintBatch: (id: string, input: PrintBatchInput) =>
    workshopWrite(`print-batches/${id}`, "PATCH", input),
  deletePrintBatch: (id: string) => workshopWrite(`print-batches/${id}`, "DELETE"),
  listFilaments: () => apiFetch<{ items: FilamentDto[] }>("/api/v1/filaments"),
  createFilament: (input: FilamentInput) => workshopWrite("filaments", "POST", input),
  updateFilament: (id: string, input: UpdateFilament) => workshopWrite(`filaments/${id}`, "PATCH", input),
  moveSpool: (id: string, input: MoveSpool) => workshopWrite(`filaments/${id}/move`, "POST", input),
  deleteFilament: (id: string) => workshopWrite(`filaments/${id}`, "DELETE"),
  listPlateFilaments: (fileId: string) =>
    apiFetch<{ items: PlateFilamentDto[] }>(`/api/v1/plate-filaments/${fileId}`),
  setPlateFilament: (fileId: string, plateIndex: number, slotIndex: number, filamentId: string | null) =>
    workshopWrite(`plate-filaments/${fileId}/${plateIndex}/${slotIndex}`, "PUT", { filamentId }),
  listPrintRuns: (target: PrintTarget, offset = 0) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (target.fileEntryId) params.set("fileEntryId", target.fileEntryId);
    if (target.modelSetId) params.set("modelSetId", target.modelSetId);
    return apiFetch<{ items: PrintRunDto[]; stats: PrintStats & { total: number }; limit: number }>(
      `/api/v1/print-runs?${params}`,
    );
  },
  recordPrintRun: (input: CreatePrintRun) => workshopWrite("print-runs", "POST", input),
  updatePrintRun: (id: string, input: UpdatePrintRun) => workshopWrite(`print-runs/${id}`, "PATCH", input),
  deletePrintRun: (id: string) => workshopWrite(`print-runs/${id}`, "DELETE"),

  // Catalog
  listFiles: (params: {
    q?: string;
    collectionId?: string | null;
    parentArchiveId?: string | null;
    storageSourceId?: string | null;
    rights?: string;
    sort?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.collectionId) sp.set("collectionId", params.collectionId);
    if (params.parentArchiveId) sp.set("parentArchiveId", params.parentArchiveId);
    if (params.storageSourceId) sp.set("storageSourceId", params.storageSourceId);
    if (params.rights && params.rights !== "all") sp.set("rights", params.rights);
    if (params.sort) sp.set("sort", params.sort);
    sp.set("limit", "250");
    return apiFetch<{ items: FileEntryDto[]; total: number }>(`/api/v1/files?${sp.toString()}`);
  },
  editFiles: (edit: BulkFileEdit) => apiFetch<{ updated: number }>("/api/v1/files/bulk", {
    method: "PATCH", body: JSON.stringify(edit),
  }),
  listCollections: () => apiFetch<{ items: { id: string; name: string; isSmart: boolean; filterAstJson?: SearchQueryAST | null }[] }>("/api/v1/collections"),
  createCollection: (data: CreateCollectionInput) => apiFetch<{ id: string }>("/api/v1/collections", {
    method: "POST", body: JSON.stringify(data),
  }),
  saveScreenshot: (id: string, image: Blob) => apiFetch<{ name: string }>(`/api/v1/files/${id}/screenshots`, {
    method: "POST", body: image, headers: { "Content-Type": "image/png" },
  }),
  listScreenshots: (id: string) => apiFetch<{ items: string[] }>(`/api/v1/files/${id}/screenshots`),
  screenshotUrl: (id: string, name: string) =>
    `/api/v1/files/${id}/screenshots/${encodeURIComponent(name)}?org_id=${encodeURIComponent(activeOrgId ?? "")}`,
  reviewLicense: (id: string) =>
    apiFetch<LicenseReview>(`/api/v1/files/${id}/license-review`, { method: "POST" }),

  getFile: (id: string) =>
    apiFetch<{ entry: FileEntryDto; children: FileEntryDto[]; printventory?: PrintventoryRecord; licenseDocuments: LicenseDocument[] }>(`/api/v1/files/${id}`),
  fileDerivativeUrl: (id: string) => activeOrgId
    ? `/api/v1/files/${id}/derivative?org_id=${encodeURIComponent(activeOrgId)}`
    : `/api/v1/files/${id}/derivative`,
  updateFile: (
    id: string,
    patch: {
      licenseSpdx?: string;
      usageRights?: UsageRightsStatus;
      rightsHolder?: string | null;
      licenseGrantUrl?: string | null;
      licenseExpiresAt?: string | null;
    },
  ) =>
    apiFetch<FileEntryDto>(`/api/v1/files/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  prepareProject: (id: string, slicer: ProjectSlicer, plateId?: number) =>
    apiFetch<PreparedProject>(`/api/v1/files/${id}/prepare-3mf`, {
      method: "POST",
      body: JSON.stringify({ slicer, plateId }),
    }),
  createSlicerToken: (
    id: string,
    options: { slicer?: SlicerId; format?: "original" | "3mf"; ttlSeconds?: number } = {},
  ) =>
    apiFetch<SlicerTokenResponse>(`/api/v1/files/${id}/slicer-token`, {
      method: "POST",
      body: JSON.stringify(options),
    }),
  handoffToPrintbuddy: (
    id: string,
    options: {
      integrationId?: string;
      addToQueue?: boolean;
      reconcileOnly?: boolean;
      folderId?: string;
    } = {},
  ) =>
    apiFetch<PrintbuddyHandoffResponse>(`/api/v1/files/${id}/handoff/printbuddy`, {
      method: "POST",
      body: JSON.stringify(options),
    }),

  gcodePreview: (id: string, sha256: string) =>
    apiFetch<GcodePreview>(`/api/v1/files/${id}/gcode-preview?sha256=${sha256}`),
  getModelSet: (id: string) =>
    apiFetch<{ files: FileEntryDto[]; gcodeRevisions: GcodeRevision[] }>(`/api/v1/model-sets/${id}`),
  linkGcode: (id: string, input: LinkGcode) =>
    apiFetch<GcodeRevision>(`/api/v1/model-sets/${id}/gcode-revisions`, {
      method: "POST", body: JSON.stringify(input),
    }),
  listModelSets: (params: { q?: string; rights?: string; modelSetId?: string | null; offset?: number }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.rights && params.rights !== "all") sp.set("rights", params.rights);
    if (params.modelSetId) sp.set("modelSetId", params.modelSetId);
    if (params.offset) sp.set("offset", String(params.offset));
    return apiFetch<{ items: ModelSetDto[] }>(`/api/v1/model-sets?${sp.toString()}`);
  },
  createModelSet: (input: CreateModelSetInput) =>
    apiFetch<ModelSetDto>("/api/v1/model-sets", { method: "POST", body: JSON.stringify(input) }),
  recentBuilds: () => apiFetch<{ items: { id: string; name: string; buildId: string; title: string; activity: string }[] }>(
    "/api/v1/model-sets/recent-builds"),
  guide: (id: string) => apiFetch<ProjectData>(`/api/v1/model-sets/${id}/guide`),
  acceptStudioReview: (id: string, input: AcceptStudioReview) =>
    apiFetch<Build>(`/api/v1/model-sets/${id}/guide/studio-review`, {
      method: "POST", headers: { "X-Enmesh-Org-Id": input.orgId }, body: JSON.stringify(input),
    }),
  copyBuild: (id: string, input: CopyBuild) =>
    apiFetch<Build>(`/api/v1/model-sets/${id}/guide/copy`, { method: "POST", body: JSON.stringify(input) }),
  queueBuild: (model: string, build: string, input: QueueBuild) =>
    apiFetch<Attempt>(`/api/v1/model-sets/${model}/guide/${build}/queue`, { method: "POST", body: JSON.stringify(input) }),
  recordMaterials: (model: string, build: string, input: RecordMaterials) =>
    apiFetch<Attempt>(`/api/v1/model-sets/${model}/guide/${build}/materials`, { method: "POST", body: JSON.stringify(input) }),
  buildOutcome: (model: string, build: string, input: Outcome) =>
    apiFetch<Attempt>(`/api/v1/model-sets/${model}/guide/${build}/outcome`, { method: "POST", body: JSON.stringify(input) }),
  saveBuild: (id: string, { id: buildId, revision, plan }: Omit<Build, "updatedAt">) =>
    apiFetch<Build>(`/api/v1/model-sets/${id}/guide/builds`, {
      method: "PUT", body: JSON.stringify({ id: buildId, revision, plan }),
    }),
  packRoles: (id: string, offset: number) =>
    apiFetch<PackRolePage>(`/api/v1/model-sets/${id}/pack-roles?offset=${offset}`),
  suggestPackRoles: (id: string, offset: number) =>
    apiFetch<{ members: PackRoleMember[]; status: "complete" | "not_needed" | "unavailable" }>(
      `/api/v1/model-sets/${id}/pack-roles/suggest?offset=${offset}`, { method: "POST" },
    ),
  savePackRoles: (id: string, changes: PackRoleChanges) =>
    apiFetch<{ saved: number }>(`/api/v1/model-sets/${id}/pack-roles`, {
      method: "PUT", body: JSON.stringify(changes),
    }),
  modelSetCoverUrl: (id: string, orgId: string) =>
    `/api/v1/model-sets/${id}/cover?org_id=${encodeURIComponent(orgId)}`,

  listCreators: () => apiFetch<{ items: CreatorDto[]; links: CreatorLink[]; canLink: boolean; matchingEnabled: boolean }>("/api/v1/creators"),
  compareCreators: (pair: CreatorPair) => apiFetch<CreatorComparison>("/api/v1/creators/match", {
    method: "POST", body: JSON.stringify(pair),
  }),
  updateCreatorLink: (pair: CreatorPair, linked: boolean) =>
    apiFetch<{ linked: boolean }>("/api/v1/creators/links", {
      method: "PUT", body: JSON.stringify({ pair, linked }),
    }),
  createCreator: (input: CreateCreatorInput) =>
    apiFetch<CreatorDto>("/api/v1/creators", { method: "POST", body: JSON.stringify(input) }),
  updateCreator: (id: string, patch: UpdateCreatorInput) =>
    apiFetch<CreatorDto>(`/api/v1/creators/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteCreator: (id: string) => apiFetch(`/api/v1/creators/${id}`, { method: "DELETE" }),

  listTags: () =>
    apiFetch<{ items: { id: string; name: string; color: string | null }[] }>("/api/v1/tags"),

  listJobs: () => apiFetch<{ items: JobDto[] }>("/api/v1/jobs?limit=30"),

  fileDownloadUrl: (id: string) =>
    activeOrgId
      ? `/api/v1/files/${id}/download?org_id=${encodeURIComponent(activeOrgId)}`
      : `/api/v1/files/${id}/download`,
  fileThumbnailUrl: (id: string) =>
    activeOrgId
      ? `/api/v1/files/${id}/thumbnail?org_id=${encodeURIComponent(activeOrgId)}`
      : `/api/v1/files/${id}/thumbnail`,
};

export function subscribeLiveEvents(onEvent: (event: LiveEvent) => void): () => void {
  const url = activeOrgId
    ? `/api/v1/events?org_id=${encodeURIComponent(activeOrgId)}`
    : "/api/v1/events";
  const source = new EventSource(url, { withCredentials: true });

  const eventTypes: LiveEvent["type"][] = [
    "job.queued",
    "job.started",
    "job.progress",
    "job.completed",
    "job.failed",
    "scan.file_indexed",
    "thumbnail.ready",
    "prints.changed",
    "hardware.changed",
  ];

  for (const type of eventTypes) {
    source.addEventListener(type, (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as LiveEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed SSE data
      }
    });
  }

  return () => source.close();
}
