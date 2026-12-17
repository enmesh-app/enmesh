import { z } from "zod";
import { PrintQueueStatusSchema } from "./printing.js";

export const StorageSourceKindSchema = z.enum(["s3", "local_ro", "local_rw"]);
export type StorageSourceKind = z.infer<typeof StorageSourceKindSchema>;

export const JobLaneSchema = z.enum(["interactive", "ingest", "analysis"]);
export type JobLane = z.infer<typeof JobLaneSchema>;

export const JobStatusSchema = z.enum(["queued", "running", "completed", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const DimensionsMmSchema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});
export type DimensionsMm = z.infer<typeof DimensionsMmSchema>;

const McpCatalogKindSchema = z.enum(["file", "model_set"]);
const mcpCatalogPage = {
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().nonnegative().default(0),
};

export const McpSearchModelsSchema = z.object({
  query: z.string().trim().max(500).default(""),
  kind: McpCatalogKindSchema.default("file"),
  ...mcpCatalogPage,
});

export const McpModelDetailsSchema = z.object({
  id: z.uuid(),
  kind: McpCatalogKindSchema.default("file"),
  ...mcpCatalogPage,
});

export const McpListCatalogEntriesSchema = z.object({
  query: z.string().trim().max(200).optional(),
  ...mcpCatalogPage,
});

export const McpPrintQueueStatusSchema = z.object({
  status: PrintQueueStatusSchema.optional(),
  ...mcpCatalogPage,
});

export const PlateMetadataSchema = z.object({
  index: z.number().int(),
  name: z.string().optional(),
  objectCount: z.number().int().optional(),
  printTimeSeconds: z.number().optional(),
  filamentGrams: z.number().optional(),
  filamentColors: z.array(z.string()).optional(),
  thumbnailKey: z.string().optional(),
});
export type PlateMetadata = z.infer<typeof PlateMetadataSchema>;

export const AssemblyPartSchema = z.object({
  id: z.string(),
  name: z.string(),
  colorHex: z.string().optional(),
  triangleCount: z.number().int().optional(),
  visibleByDefault: z.boolean().optional(),
});
export type AssemblyPart = z.infer<typeof AssemblyPartSchema>;

export const CadEvalSummarySchema = z.object({
  engine: z.string(),
  bodyCount: z.number().int(),
  totalFaces: z.number().int().optional(),
  totalEdges: z.number().int().optional(),
  closed: z.boolean().optional(),
});
export type CadEvalSummary = z.infer<typeof CadEvalSummarySchema>;

export const CadSourceMetadataSchema = z.object({
  sourceApp: z.string().optional(),
  formatVersion: z.string().optional(),
  designName: z.string().optional(),
  components: z.array(z.string()).optional(),
  notes: z.string().optional(),
});
export type CadSourceMetadata = z.infer<typeof CadSourceMetadataSchema>;

const GcodeInfoSchema = z.object({
  slicerName: z.string().optional(),
  printer: z.string().optional(),
  profile: z.string().optional(),
  material: z.string().optional(),
  layerHeightMm: z.number().optional(),
  nozzleC: z.number().optional(),
  bedC: z.number().optional(),
  filamentGrams: z.number().optional(),
  filamentMm: z.number().optional(),
  printTimeSeconds: z.number().optional(),
});
export type GcodePlate = {
  name: string;
  info: z.infer<typeof GcodeInfoSchema>;
  layers: { z: number; lines: [number, number, number, number][] }[];
};
export type GcodePreview = { plates: GcodePlate[]; simplified: boolean };

const sliceHash = z.string().regex(/^[0-9a-f]{64}$/);
export const LinkGcodeSchema = z.object({
  fileEntryId: z.string().uuid(),
  sourceFileEntryId: z.string().uuid(),
  sha256: sliceHash,
  sourceSha256: sliceHash,
});
export type LinkGcode = z.infer<typeof LinkGcodeSchema>;
export type GcodeRevision = LinkGcode & { version: number; modelSetId: string; createdAt: string };

export const ExtractedMetaSchema = z.object({
  gcode: z.object({
    sha256: sliceHash,
    layerCount: z.number().int().nonnegative(),
    plates: z.array(GcodeInfoSchema),
  }).optional(),
  triangleCount: z.number().int().optional(),
  vertexCount: z.number().int().optional(),
  volumeMm3: z.number().optional(),
  surfaceAreaMm2: z.number().optional(),
  isBinary: z.boolean().optional(),
  plates: z.array(PlateMetadataSchema).optional(),
  filaments: z
    .array(
      z.object({
        slot: z.number().int().optional(),
        type: z.string().optional(),
        color: z.string().optional(),
        usedGrams: z.number().optional(),
      }),
    )
    .optional(),
  slicerName: z.string().optional(),
  archiveMemberCount: z.number().int().optional(),
  archiveManifestHash: z.string().optional(),
  webDerivativeKey: z.string().optional(),
  assemblyParts: z.array(AssemblyPartSchema).optional(),
  partCount: z.number().int().optional(),
  cadEval: CadEvalSummarySchema.optional(),
  layers: z.array(z.string()).optional(),
  cadMetadata: CadSourceMetadataSchema.optional(),
  cadProvenance: z
    .object({
      projectId: z.string(),
      revisionId: z.string(),
      parentRevisionId: z.string().nullable().optional(),
      cadEngine: z.string(),
      role: z.string(),
    })
    .optional(),
});
export type ExtractedMeta = z.infer<typeof ExtractedMetaSchema>;

export const SetupInitRequestSchema = z.object({
  adminName: z.string().min(1).max(120),
  adminEmail: z.string().email(),
  adminPassword: z.string().min(8).max(128),
  organizationName: z.string().min(1).max(120).default("Personal Workshop"),
  nasLibraryPath: z.string().max(500).optional(),
});
export type SetupInitRequest = z.infer<typeof SetupInitRequestSchema>;

export const CreateStorageSourceSchema = z.object({
  name: z.string().min(1).max(120),
  kind: StorageSourceKindSchema,
  isManagedInbox: z.boolean().default(false),
  rootPath: z.string().max(1024).optional(),
  s3Bucket: z.string().max(255).optional(),
  s3Prefix: z.string().max(512).optional(),
  s3Endpoint: z.string().url().optional().or(z.literal("")),
  s3Region: z.string().max(64).optional(),
  scanScheduleCron: z.string().max(64).optional(),
});
export type CreateStorageSourceInput = z.infer<typeof CreateStorageSourceSchema>;

export const UsageRightsStatusSchema = z.enum([
  "owned",
  "licensed",
  "personal_only",
  "third_party_exclusive",
  "unverified",
]);

export const CommercialMembershipStatusSchema = z.enum(["none", "active", "expired"]);
export type CommercialMembershipStatus = z.infer<typeof CommercialMembershipStatusSchema>;

export const CreateModelSetSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  creatorId: z.string().uuid().nullable().optional(),
  sourceUrl: z.string().url().nullable().optional().or(z.literal("")),
  licenseSpdx: z.string().max(64).default("UNKNOWN"),
  usageRights: UsageRightsStatusSchema.optional(),
  rightsHolder: z.string().max(200).nullable().optional(),
  licenseGrantUrl: z.string().url().nullable().optional().or(z.literal("")),
  licenseExpiresAt: z.string().nullable().optional(),
  commercialPrintsAllowed: z.boolean().nullable().optional(),
  attributionRequired: z.boolean().default(false),
  sourceTermsUrl: z.string().url().nullable().optional().or(z.literal("")),
  notes: z.string().max(10000).optional(),
  fileEntryIds: z.array(z.string().uuid()).default([]),
  tags: z.array(z.string().min(1).max(64)).default([]),
});
export type CreateModelSetInput = z.infer<typeof CreateModelSetSchema>;

export const UpdateModelSetSchema = CreateModelSetSchema.partial();
export type UpdateModelSetInput = z.infer<typeof UpdateModelSetSchema>;

export const PACK_ROLE_PAGE_SIZE = 24;
export const PackRoleSchema = z.enum([
  "printable_primary", "presupported_variant", "unsupported_variant", "assembly_component",
  "render_photo", "license_or_docs", "slicer_project",
]);
export type PackRole = z.infer<typeof PackRoleSchema>;
export const PACK_ROLE_LABELS: Record<PackRole, string> = {
  printable_primary: "Primary printable",
  presupported_variant: "Pre-supported variant",
  unsupported_variant: "Unsupported variant",
  assembly_component: "Assembly component",
  render_photo: "Render or photo",
  license_or_docs: "License or documentation",
  slicer_project: "Slicer project",
};

export const PackRoleChangesSchema = z.array(z.object({
  id: z.string().uuid().toLowerCase(),
  role: PackRoleSchema.nullable(),
  revision: z.string().length(64),
})).min(1).max(PACK_ROLE_PAGE_SIZE).refine(
  rows => new Set(rows.map(row => row.id)).size === rows.length,
  "Choose one role per file.",
);
export type PackRoleChanges = z.infer<typeof PackRoleChangesSchema>;
// Keep the v1 source value for stored creator links and existing API clients.
export const DECISION_MODEL_SOURCE = "jev" as const;
export type PackRoleSuggestion = { role: PackRole; source: "rules" | typeof DECISION_MODEL_SOURCE };
export type PackRoleMember = {
  id: string;
  filename: string;
  path: string;
  role: string;
  revision: string;
  suggestion: PackRoleSuggestion | null;
};
export type PackRolePage = {
  members: PackRoleMember[];
  total: number;
  canEdit: boolean;
  modelEnabled: boolean;
};

export const CreateCreatorSchema = z.object({
  name: z.string().min(1).max(160),
  websiteUrl: z.string().url().nullable().optional().or(z.literal("")),
  notes: z.string().max(4000).optional(),
  commercialMembershipStatus: CommercialMembershipStatusSchema.default("none"),
  commercialTierName: z.string().max(160).nullable().optional(),
  commercialExpiresAt: z.string().nullable().optional(),
  commercialTermsUrl: z.string().url().nullable().optional().or(z.literal("")),
});
export type CreateCreatorInput = z.infer<typeof CreateCreatorSchema>;

export const UpdateCreatorSchema = CreateCreatorSchema.partial();
export type UpdateCreatorInput = z.infer<typeof UpdateCreatorSchema>;

export const CreatorPairSchema = z.tuple([z.string().uuid(), z.string().uuid()])
  .transform(([a, b]): [string, string] => [a.toLowerCase(), b.toLowerCase()])
  .refine(([a, b]) => a !== b, "Select two different creators.");
export type CreatorPair = z.infer<typeof CreatorPairSchema>;

export type CreatorLink = {
  firstCreatorId: string;
  secondCreatorId: string;
  source: "manual" | typeof DECISION_MODEL_SOURCE;
};

export type CreatorComparison = {
  pair: CreatorPair;
  sameProfile: boolean;
} & ({
  status: "assessed";
  recommendation: "separate" | "manual_review" | "linked";
  confidence: number;
  sameName: number;
  sameAccount: number;
  sameBrand: number;
} | {
  status: "unavailable";
});

export const CreateCollectionSchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(2000).optional(),
  isSmart: z.boolean().default(false),
  filterQuery: z.string().max(1000).optional(),
});
export type CreateCollectionInput = z.infer<typeof CreateCollectionSchema>;

export const CreateOrganizationSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
});
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationSchema>;

export const LiveEventSchema = z.object({
  type: z.enum([
    "job.queued",
    "job.started",
    "job.progress",
    "job.completed",
    "job.failed",
    "scan.file_indexed",
    "thumbnail.ready",
    "prints.changed",
    "hardware.changed",
  ]),
  orgId: z.string().uuid(),
  jobId: z.string().uuid().optional(),
  fileEntryId: z.string().uuid().optional(),
  storageSourceId: z.string().uuid().optional(),
  progress: z.number().min(0).max(100).optional(),
  message: z.string().optional(),
  timestamp: z.string(),
});
export type LiveEvent = z.infer<typeof LiveEventSchema>;

// =============================================================================
// Profile, Personal Preferences & Workspace Configuration
// =============================================================================

export const UserPreferencesSchema = z.object({
  theme: z.enum(["system", "dark", "light"]).default("dark"),
  gridDensity: z.enum(["compact", "comfortable", "spacious"]).default("comfortable"),
  defaultSort: z.enum(["newest", "name_asc", "size_desc", "format", "relevance"]).default("newest"),
  defaultSlicer: z.enum(["orcaslicer", "bambustudio", "prusaslicer", "cura"]).default("orcaslicer"),
  viewerDefaultShading: z.enum(["solid", "wireframe", "xray"]).default("solid"),
  viewerShowGrid: z.boolean().default(true),
  viewerAutoRotate: z.boolean().default(false),
  viewerMaterialColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#2dd4bf"),
  measurementUnit: z.enum(["mm", "in"]).default("mm"),
  showArchiveContentsInline: z.boolean().default(false),
  defaultLicenseSpdx: z.string().max(64).default("UNKNOWN"),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const UpdateUserPreferencesSchema = UserPreferencesSchema.partial();
export type UpdateUserPreferencesInput = z.infer<typeof UpdateUserPreferencesSchema>;

export const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  bio: z.string().max(500).nullable().optional(),
  image: z.string().url().nullable().optional().or(z.literal("")),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>;

export const AiProviderSchema = z.enum([
  "none",
  "ollama",
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "openai_compatible",
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const SEARCH_EMBEDDING_DEFAULT_MODELS = {
  ollama: "nomic-embed-text",
  gemini: "gemini-embedding-001",
  openrouter: "google/gemini-embedding-001",
} as const;

export const WorkspaceCaptionProviderSchema = z.enum(["anthropic", "gemini", "openai", "openrouter"]);
export type WorkspaceCaptionProvider = z.infer<typeof WorkspaceCaptionProviderSchema>;
export const WorkspaceKeyProviderSchema = z.enum(["anthropic", "gemini", "openai", "openrouter"]);
export type WorkspaceKeyProvider = z.infer<typeof WorkspaceKeyProviderSchema>;
export const AiVisionProviderSchema = z.enum(["ollama", "openai_compatible", ...WorkspaceCaptionProviderSchema.options]);
export type AiVisionProvider = z.infer<typeof AiVisionProviderSchema>;
export const WORKSPACE_KEY_PROVIDER_NAMES: Record<WorkspaceKeyProvider, string> = {
  anthropic: "Anthropic",
  gemini: "Gemini",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

export const WorkspaceProviderKeySchema = z.object({
  apiKey: z.string().trim().min(1).max(500).regex(/^[!-~]+$/),
});
export type WorkspaceProviderKeyStatus = {
  storageReady: boolean;
  configured: WorkspaceKeyProvider[];
};
export type WorkspaceProviderKeyTest = {
  status: "valid" | "rejected" | "unavailable" | "missing" | "unreadable";
};

// Workspace rows and v1 clients can still use the original consent names.
const legacyConsentKeys = {
  aiThumbnailMatchingEnabled: "jevThumbnailMatchingEnabled",
  aiCreatorMatchingEnabled: "jevCreatorMatchingEnabled",
  aiPackClassificationEnabled: "jevPackClassificationEnabled",
  aiLicenseTriageEnabled: "jevLicenseTriageEnabled",
} as const;
type ConsentKey = keyof typeof legacyConsentKeys;

export function decisionModelEnabled(settings: Record<string, unknown> | undefined, key: ConsentKey) {
  if (settings?.aiEnabled !== true) return false;
  return settings[Object.hasOwn(settings, key) ? key : legacyConsentKeys[key]] === true;
}

function normalizeConsentKeys(settings: Record<string, unknown>) {
  const result = { ...settings };
  for (const [key, legacy] of Object.entries(legacyConsentKeys)) {
    if (!Object.hasOwn(result, key) && Object.hasOwn(result, legacy)) result[key] = result[legacy];
    delete result[legacy];
  }
  return result;
}

export function workspaceSettingsForV1(settings: WorkspaceSettings) {
  const aliases = Object.entries(legacyConsentKeys).map(([key, legacy]) => [legacy, settings[key as ConsentKey]]);
  return { ...settings, ...Object.fromEntries(aliases) };
}

const workspaceFields = z.object({
  description: z.string().max(1000).default(""),
  publicCatalogEnabled: z.boolean().default(false),
  defaultLicenseSpdx: z.string().max(64).default("UNKNOWN"),
  autoScanEnabled: z.boolean().default(true),
  scanIntervalMinutes: z.number().int().min(5).max(1440).default(60),
  indexArchivesInPlace: z.array(z.enum(["zip", "rar", "7z", "tar"])).default(["zip"]),
  ignorePatterns: z.array(z.string().max(120)).default(["__MACOSX", ".DS_Store", "Thumbs.db", "*.tmp"]),
  thumbnailResolution: z.union([z.literal(256), z.literal(512), z.literal(1024)]).default(512),
  thumbnailStyle: z.enum(["studio_dark", "studio_light", "blueprint"]).default("studio_dark"),
  aiEnabled: z.boolean().default(false),
  aiProvider: AiProviderSchema.default("none"),
  aiBaseUrl: z.string().max(500).default("http://localhost:11434/v1"),
  aiVisionEnabled: z.boolean().default(false),
  aiThumbnailMatchingEnabled: z.boolean().default(false),
  aiCreatorMatchingEnabled: z.boolean().default(false),
  aiPackClassificationEnabled: z.boolean().default(false),
  aiLicenseTriageEnabled: z.boolean().default(false),
  aiVisionProvider: AiVisionProviderSchema.default("ollama"),
  aiVisionModel: z.string().max(120).default("llava:13b"),
  aiEmbeddingModel: z.string().max(120).default(SEARCH_EMBEDDING_DEFAULT_MODELS.ollama),
});
export const WorkspaceSettingsSchema = z.record(z.string(), z.unknown()).transform(normalizeConsentKeys).pipe(workspaceFields);
export type WorkspaceSettings = z.infer<typeof WorkspaceSettingsSchema>;

// Remove defaults before partial() so a PATCH never resets omitted consents.
type Fields = typeof workspaceFields.shape;
const patchFields = Object.fromEntries(
  Object.entries(workspaceFields.shape).map(([key, field]) => [key, field.removeDefault()]),
) as { [K in keyof Fields]: ReturnType<Fields[K]["removeDefault"]> };

const workspacePatch = z.object(patchFields).partial().extend({
  workspaceName: z.string().min(1).max(120).optional(),
  workspaceSlug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  aiApiKey: z.string().max(500).optional(),
  clearAiApiKey: z.boolean().optional(),
});
export const UpdateWorkspaceSettingsSchema = z.record(z.string(), z.unknown())
  .superRefine((input, ctx) => {
    // A client can echo both names from a GET. Never silently discard a revocation.
    for (const [key, legacy] of Object.entries(legacyConsentKeys)) {
      if (Object.hasOwn(input, key) && Object.hasOwn(input, legacy) && input[key] !== input[legacy]) {
        ctx.addIssue({ code: "custom", path: [key], message: "Conflicting permissions. Send only one name for this permission." });
      }
    }
  })
  .transform(normalizeConsentKeys).pipe(workspacePatch);
export type UpdateWorkspaceSettingsInput = z.infer<typeof UpdateWorkspaceSettingsSchema>;

export const DuplicateThumbnailPairSchema = z.tuple([z.string().uuid(), z.string().uuid()])
  .refine(([left, right]) => left.toLowerCase() !== right.toLowerCase(), "Select two different files.");
export type DuplicateThumbnailPair = z.infer<typeof DuplicateThumbnailPairSchema>;

export type DuplicateThumbnailMatch = {
  pair: DuplicateThumbnailPair;
  evidence: { matchStage: number; cosineSimilarity: number | null };
} & ({
  status: "matched";
  recommendation: "separate" | "manual_review" | "possible_match";
  score: number;
  confidence: number;
  sameBaseModel: number;
  supportVariant: number;
  designDifference: number;
} | {
  status: "unavailable";
  reason: "preview_unavailable" | "provider_unavailable";
});

export const IntegrationKindSchema = z.enum(["printbuddy", "enmesh_studio", "spoolman", "webhook"]);
export type IntegrationKind = z.infer<typeof IntegrationKindSchema>;

export const CreateIntegrationSchema = z.object({
  kind: IntegrationKindSchema,
  name: z.string().min(1).max(120),
  baseUrl: z.string().url().max(500),
  publicOrigin: z.string().url().max(500).optional().or(z.literal("")),
  apiKey: z.string().max(500).optional(),
  enabled: z.boolean().default(true),
  defaultFolderId: z.string().max(120).optional(),
});
export type CreateIntegrationInput = z.infer<typeof CreateIntegrationSchema>;

export const UpdateIntegrationSchema = CreateIntegrationSchema.partial();
export type UpdateIntegrationInput = z.infer<typeof UpdateIntegrationSchema>;

// =============================================================================
// Enmesh Studio Revision Ingest (#33) & Manyfold v0 Compatibility (#34)
// =============================================================================

export const StudioCadEngineSchema = z.enum(["solidcraft", "freecad", "external", "unknown"]);
export type StudioCadEngine = z.infer<typeof StudioCadEngineSchema>;

export const StudioRevisionFileRoleSchema = z.enum([
  "cad_source",
  "cad_interchange",
  "preview_mesh",
  "program",
  "gcode",
  "attachment",
]);
export type StudioRevisionFileRole = z.infer<typeof StudioRevisionFileRoleSchema>;

export const StudioMeasurementSchema = z
  .object({
    name: z.string().min(1).max(160),
    valueMm: z.number().optional(),
    targetMm: z.number().optional(),
    passed: z.boolean().optional(),
    note: z.string().max(500).optional(),
  })
  .passthrough();
export type StudioMeasurement = z.infer<typeof StudioMeasurementSchema>;

export const StudioRevisionMetadataSchema = z.object({
  projectId: z.string().min(1).max(160),
  projectName: z.string().min(1).max(200),
  revisionId: z.string().min(1).max(160),
  parentRevisionId: z.string().min(1).max(160).nullable().optional(),
  cadEngine: StudioCadEngineSchema.default("solidcraft"),
  cadEngineVersion: z.string().max(64).optional(),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  notes: z.string().max(10000).optional(),
  sourceUrl: z.string().url().nullable().optional().or(z.literal("")),
  modelSetId: z.string().uuid().optional(),
  licenseSpdx: z.string().max(64).default("UNKNOWN"),
  usageRights: UsageRightsStatusSchema.optional(),
  rightsHolder: z.string().max(200).nullable().optional(),
  tags: z.array(z.string().min(1).max(64)).default([]),
  dimensionsMm: DimensionsMmSchema.nullable().optional(),
  measurements: z.array(StudioMeasurementSchema).default([]),
  checks: z.array(z.record(z.string(), z.unknown())).default([]),
});
export type StudioRevisionMetadata = z.infer<typeof StudioRevisionMetadataSchema>;

export const StudioRevisionArtifactInputSchema = z.object({
  filename: z.string().min(1).max(255),
  role: StudioRevisionFileRoleSchema.optional(),
  contentBase64: z.string().min(1),
  contentType: z.string().max(160).optional(),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
});
export type StudioRevisionArtifactInput = z.infer<typeof StudioRevisionArtifactInputSchema>;

export const StudioRevisionIngestJsonSchema = StudioRevisionMetadataSchema.extend({
  files: z.array(StudioRevisionArtifactInputSchema).min(1).max(32),
});
export type StudioRevisionIngestJsonInput = z.infer<typeof StudioRevisionIngestJsonSchema>;

export const StudioRevisionFileSummarySchema = z.object({
  fileEntryId: z.string().uuid(),
  filename: z.string(),
  format: z.string(),
  category: z.string(),
  role: StudioRevisionFileRoleSchema,
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string(),
  relativePath: z.string(),
  jobId: z.string().uuid().nullable(),
});
export type StudioRevisionFileSummary = z.infer<typeof StudioRevisionFileSummarySchema>;

export const StudioRevisionIngestResponseSchema = z.object({
  idempotencyKey: z.string(),
  replayed: z.boolean(),
  modelSetId: z.string().uuid(),
  modelSetUrl: z.string(),
  projectId: z.string(),
  revisionId: z.string(),
  parentRevisionId: z.string().nullable(),
  cadEngine: StudioCadEngineSchema,
  files: z.array(StudioRevisionFileSummarySchema),
  jobIds: z.array(z.string().uuid()),
});
export type StudioRevisionIngestResponse = z.infer<typeof StudioRevisionIngestResponseSchema>;

export const ManyfoldUploadFileRefSchema = z.object({
  id: z.string().min(1).max(512),
  name: z.string().min(1).max(255),
});
export type ManyfoldUploadFileRef = z.infer<typeof ManyfoldUploadFileRefSchema>;

export const ManyfoldCreateModelSchema = z.object({
  name: z.string().min(1).max(200),
  files: z.array(ManyfoldUploadFileRefSchema).min(1).max(32),
});
export type ManyfoldCreateModelInput = z.infer<typeof ManyfoldCreateModelSchema>;

// =============================================================================
// Signed Slicer Download Tokens (#35) & Printbuddy Handoff (#36)
// =============================================================================

export const SlicerIdSchema = z.enum(["orcaslicer", "bambustudio", "prusaslicer", "cura"]);

export const CreateSlicerTokenSchema = z.object({
  slicer: SlicerIdSchema.optional(),
  format: z.enum(["original", "3mf"]).optional(),
  ttlSeconds: z.number().int().min(30).max(900).default(300),
});
export type CreateSlicerTokenInput = z.infer<typeof CreateSlicerTokenSchema>;

export const SlicerTokenResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.string(),
  downloadPath: z.string(),
  downloadUrl: z.string(),
  filename: z.string(),
  format: z.enum(["original", "3mf"]),
  slicerUri: z.string().nullable(),
});
export type SlicerTokenResponse = z.infer<typeof SlicerTokenResponseSchema>;

export const PrintbuddyHandoffRequestSchema = z.object({
  integrationId: z.string().uuid().optional(),
  addToQueue: z.boolean().default(false),
  reconcileOnly: z.boolean().default(false),
  folderId: z.string().max(120).optional(),
});
export type PrintbuddyHandoffRequest = z.infer<typeof PrintbuddyHandoffRequestSchema>;

export const PrintbuddyHandoffResponseSchema = z.object({
  ok: z.literal(true),
  libraryFileId: z.union([z.number().int().positive(), z.string().min(1)]),
  filename: z.string(),
  sha256: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  reconciled: z.boolean(),
  queued: z.boolean(),
  viewerUrl: z.string(),
  integrationId: z.string().uuid(),
  integrationName: z.string(),
});
export type PrintbuddyHandoffResponse = z.infer<typeof PrintbuddyHandoffResponseSchema>;

export const ResolveDuplicateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep_both"), memberIds: z.array(z.string().uuid()).min(2) }),
  z.object({ action: z.literal("merge"), memberIds: z.array(z.string().uuid()).min(2), name: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal("hide"), fileId: z.string().uuid() }),
  z.object({ action: z.literal("trash"), fileId: z.string().uuid() }),
]);
export type ResolveDuplicate = z.infer<typeof ResolveDuplicateSchema>;

export const BulkFileEditSchema = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(250),
  creatorId: z.string().uuid().nullable().optional(),
  addTags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  removeTags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  usageRights: UsageRightsStatusSchema.optional(),
  rightsHolder: z.string().trim().max(200).nullable().optional(),
  licenseSpdx: z.string().trim().min(1).max(64).optional(),
}).strict().refine(({ fileIds, ...changes }) =>
  new Set(fileIds).size === fileIds.length && Object.keys(changes).length > 0);
export type BulkFileEdit = z.infer<typeof BulkFileEditSchema>;

export const CAPTURE_SCOPE = "capture:write";
export const CAPTURE_PROJECTS_SCOPE = "capture:projects";
export const CaptureProjectQuery = z.strictObject({
  project: z.string().max(80).regex(/^(?:printables|makerworld):[0-9]+$/),
  search: z.string().trim().max(200),
});
export const CaptureProjectResults = z.object({
  items: z.array(z.object({ id: z.uuid(), name: z.string() })).max(20),
  more: z.boolean(),
});
const CaptureCandidateSourceSchema = z.enum([
  "site_title", "open_graph_title", "social_title", "heading", "tab_title",
  "site_creator", "author_meta", "marked_author",
]);
export type CaptureCandidateSource = z.infer<typeof CaptureCandidateSourceSchema>;

function captureMetadataCandidates(maxLength: number) {
  const value = z.string().trim().min(1).max(maxLength);
  return z.array(z.union([value, z.object({ value, source: CaptureCandidateSourceSchema }).strict()])).max(6);
}

export const CaptureCandidatesSchema = z.object({
  titles: captureMetadataCandidates(200),
  creators: captureMetadataCandidates(160),
  merchantLabels: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
}).strict();
export type CaptureCandidates = z.infer<typeof CaptureCandidatesSchema>;
export type CaptureSuggestions = {
  enabled: boolean;
  title?: string;
  creator?: string;
};
const CaptureUploadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
export const CaptureMetadataSchema = z.object({
  // New batches use a client nonce. An explicit destination must match the source project.
  batchId: z.uuid().toLowerCase().optional(),
  modelSetId: z.uuid().toLowerCase().optional(),
  name: z.string().trim().min(1).max(200),
  creatorName: z.string().trim().min(1).max(160).optional(),
  patreonPostDate: z.iso.date().optional(),
  linkedModelSetId: z.uuid().optional(),
  sourceUrl: z.string().url().max(2048).refine(value => /^https?:\/\//i.test(value)).optional(),
  usageRights: UsageRightsStatusSchema.default("unverified"),
  rightsHolder: z.string().trim().min(1).max(200).optional(),
  licenseSpdx: z.string().trim().min(1).max(64).default("UNKNOWN"),
}).strict();
export const PatreonLinkSchema = z.strictObject({
  postId: z.string().regex(/^[1-9]\d{0,23}$/),
  linkedModelSetId: z.uuid(),
});
export const PatreonCaptureStatusQuery = z.strictObject({
  postIds: z.array(z.string().regex(/^[1-9]\d{0,23}$/)).max(100),
});
export const PatreonStatusResults = z.strictObject({
  items: z.array(z.strictObject({
    postId: z.string().regex(/^[1-9]\d{0,23}$/),
    id: z.uuid(),
    name: z.string(),
    linkedModelSetId: z.uuid().optional(),
  })).max(100),
});
export const CompleteCaptureSchema = CaptureMetadataSchema.extend({
  uploadId: CaptureUploadIdSchema,
  coverUploadId: CaptureUploadIdSchema.optional(),
}).refine(value => value.uploadId !== value.coverUploadId &&
  !(value.modelSetId && (value.batchId || value.coverUploadId)));
export type CompleteCapture = z.input<typeof CompleteCaptureSchema>;
