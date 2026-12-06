import { z } from "zod";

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

export const ExtractedMetaSchema = z.object({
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
// Profile, Personal Preferences & Workspace Configuration (Meshory / PrintStash / Manyfold)
// =============================================================================

export const UserPreferencesSchema = z.object({
  theme: z.enum(["system", "dark", "light"]).default("dark"),
  gridDensity: z.enum(["compact", "comfortable", "spacious"]).default("comfortable"),
  defaultSort: z.enum(["newest", "name_asc", "size_desc", "format"]).default("newest"),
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

export const WorkspaceSettingsSchema = z.object({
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
  aiVisionModel: z.string().max(120).default("llava:13b"),
  aiEmbeddingModel: z.string().max(120).default("nomic-embed-text"),
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettingsSchema>;

export const UpdateWorkspaceSettingsSchema = WorkspaceSettingsSchema.partial().extend({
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
export type UpdateWorkspaceSettingsInput = z.infer<typeof UpdateWorkspaceSettingsSchema>;

export const IntegrationKindSchema = z.enum(["printbuddy", "enmesh_studio", "spoolman", "webhook"]);
export type IntegrationKind = z.infer<typeof IntegrationKindSchema>;

export const CreateIntegrationSchema = z.object({
  kind: IntegrationKindSchema,
  name: z.string().min(1).max(120),
  baseUrl: z.string().url().max(500),
  apiKey: z.string().max(500).optional(),
  enabled: z.boolean().default(true),
  defaultFolderId: z.string().max(120).optional(),
});
export type CreateIntegrationInput = z.infer<typeof CreateIntegrationSchema>;

export const UpdateIntegrationSchema = CreateIntegrationSchema.partial();
export type UpdateIntegrationInput = z.infer<typeof UpdateIntegrationSchema>;
