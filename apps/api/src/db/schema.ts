import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  AlertChannel, AlertKind, AlertSettings, PrinterStatus, TimelineKind, PrinterGrants, PrinterAction, PrinterActionRecord,
  WorkshopEventKind, WorkshopTransferPreview, WorkshopJob, WorkshopPreferences, WorkshopProfile, PlatePlan, PlateSetup, PlateEvidence, SpoolLocation,
} from "@enmesh/shared";
import type { DimensionsMm, ExtractedMeta, InventoryKind, PrinterInput, WorkspaceKeyProvider } from "@enmesh/shared";

const pgVector = customType<{ data: number[]; driverData: string; config: { dimensions: number } }>(
  {
    dataType(config) {
      return config?.dimensions ? `vector(${config.dimensions})` : "vector";
    },
    toDriver(value: number[]): string {
      return `[${value.join(",")}]`;
    },
    fromDriver(value: string): number[] {
      return value
        .replace(/^\[|\]$/g, "")
        .split(",")
        .filter(Boolean)
        .map(Number);
    },
  },
);

const pgBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const storageSourceKindEnum = pgEnum("storage_source_kind", ["s3", "local_ro", "local_rw"]);
export const membershipRoleEnum = pgEnum("membership_role", ["owner", "admin", "member", "viewer"]);
export const jobLaneEnum = pgEnum("job_lane", ["interactive", "ingest", "analysis"]);
export const jobStatusEnum = pgEnum("job_status", [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

// =============================================================================
// Auth, Users, Organizations & Tenancy (Better Auth compatible + Multi-Tenant)
// =============================================================================

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  bio: text("bio"),
  isInstanceAdmin: boolean("is_instance_admin").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  prefsJson: jsonb("prefs_json").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workspaceSettings = pgTable("workspace_settings", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  settingsJson: jsonb("settings_json").$type<Record<string, unknown>>().notNull().default({}),
  aiApiKeySecret: text("ai_api_key_secret"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workspacePrinters = pgTable("workspace_printers", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind").$type<PrinterInput["kind"]>().notNull(),
  disconnected: boolean("disconnected").notNull().default(false),
  servicePaused: boolean("service_paused").notNull().default(false),
  connectionVersion: uuid("connection_version").notNull().defaultRandom(),
  controlGrants: jsonb("control_grants").$type<PrinterGrants>().notNull().default({ owner: [], admin: [] }),
  inspection: jsonb("inspection").$type<{ userId: string; checkedAt: string; status: PrinterStatus; requestId?: string }>(),
  workshop: jsonb("workshop").$type<WorkshopProfile>().notNull().default({}),
  username: text("username"),
  serial: text("serial"),
  syncRevision: integer("sync_revision").notNull().default(0),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  origin: text("origin").notNull(),
  encryptedKey: text("encrypted_key"),
}, (t) => [
  uniqueIndex("workspace_printers_origin").on(t.orgId, t.origin).where(sql`NOT ${t.disconnected}`),
  uniqueIndex("workspace_printers_org_id_id_key").on(t.orgId, t.id),
  check("workspace_printers_kind_check", sql`${t.kind} IN ('moonraker', 'prusalink', 'bambu', 'octoprint', 'spoolman', 'filaman')`),
]);

export const printerActions = pgTable("printer_actions", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  printerId: uuid("printer_id").notNull(),
  connectionVersion: uuid("connection_version").notNull(),
  actorId: text("actor_id").notNull(),
  action: text("action").$type<PrinterAction>().notNull(),
  filename: text("filename"),
  jobId: text("job_id"),
  queueId: uuid("queue_id"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  outcome: text("outcome").$type<Exclude<PrinterActionRecord["outcome"], "checked">>().notNull().default("pending"),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  checkedBy: text("checked_by"),
}, t => [
  foreignKey({ columns: [t.orgId, t.printerId], foreignColumns: [workspacePrinters.orgId, workspacePrinters.id] }).onDelete("cascade"),
  index("printer_action_history").on(t.orgId, t.printerId, t.requestedAt.desc()),
  uniqueIndex("one_unresolved_action").on(t.orgId, t.printerId)
    .where(sql`${t.checkedAt} IS NULL AND ${t.outcome} IN ('pending','unknown')`),
]);

export const workshopPreferences = pgTable("workshop_preferences", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  preferences: jsonb("preferences").$type<WorkshopPreferences>().notNull(),
}, t => [primaryKey({ columns: [t.orgId, t.userId] })]);

export const workshopTransferRecords = pgTable("workshop_transfer_records", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  source: uuid("source").notNull(),
  kind: text("kind").$type<"profile" | "spool" | "queue" | "run" | "history">().notNull(),
  sourceId: uuid("source_id").notNull(),
  targetId: uuid("target_id"),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.orgId, t.source, t.kind, t.sourceId] }),
  check("workshop_transfer_records_kind_check", sql`${t.kind} IN ('profile','spool','queue','run','history')`),
]);

export const workshopTransferPreviews = pgTable("workshop_transfer_previews", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  digest: text("digest").notNull(),
  plan: jsonb("plan").$type<WorkshopTransferPreview>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("workshop_transfer_previews_org").on(t.orgId, t.createdAt)]);

export const workshopRuleSettings = pgTable("workshop_rule_settings", {
  orgId: uuid("org_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  enabledAt: timestamp("enabled_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
});

export const workshopRules = pgTable("workshop_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind").$type<WorkshopEventKind>().notNull(),
  groupName: text("group_name"),
  threshold: numeric("threshold").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index("workshop_rules_org").on(t.orgId),
  check("workshop_rules_kind_check", sql`${t.kind} IN ('bed-cooled','low-stock')`),
  check("workshop_rules_threshold_check", sql`${t.threshold} > 0`),
]);

export const workshopRuleSamples = pgTable("workshop_rule_samples", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").notNull().references(() => workshopRules.id, { onDelete: "cascade" }),
  targetId: uuid("target_id").notNull(),
  value: numeric("value").notNull(),
  sourceKey: text("source_key").notNull(),
  sampleAt: timestamp("sample_at", { withTimezone: true }).notNull(),
}, t => [primaryKey({ columns: [t.orgId, t.ruleId, t.targetId] })]);

export const workshopRuleResults = pgTable("workshop_rule_results", {
  seq: bigint("seq", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").references(() => workshopRules.id, { onDelete: "set null" }),
  kind: text("kind").$type<WorkshopEventKind>().notNull(),
  targetId: uuid("target_id").notNull(),
  targetName: text("target_name").notNull(),
  name: text("name").notNull(),
  status: text("status").$type<"open" | "done">().notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  sampleAt: timestamp("sample_at", { withTimezone: true }).notNull(),
  sourceKey: text("source_key").notNull(),
}, t => [
  unique("workshop_rule_results_org_id_rule_id_target_id_source_key_key").on(t.orgId, t.ruleId, t.targetId, t.sourceKey),
  index("workshop_rule_results_org").on(t.orgId, t.seq.desc()),
  check("workshop_rule_results_kind_check", sql`${t.kind} IN ('bed-cooled','low-stock')`),
  check("workshop_rule_results_status_check", sql`${t.status} IN ('open','done')`),
]);

export const workshopWebhooks = pgTable("workshop_webhooks", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").$type<WorkshopEventKind>().notNull(),
  userId: text("user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  lastSeq: bigint("last_seq", { mode: "bigint" }).notNull().default(0n),
  delivery: text("delivery").$type<"attempted" | "sent" | "failed">(),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
}, t => [
  primaryKey({ columns: [t.orgId, t.kind] }),
  foreignKey({ name: "workshop_webhooks_org_id_user_id_fkey", columns: [t.orgId, t.userId],
    foreignColumns: [memberships.orgId, memberships.userId] }).onDelete("cascade"),
  check("workshop_webhooks_kind_check", sql`${t.kind} IN ('bed-cooled','low-stock')`),
  check("workshop_webhooks_delivery_check", sql`${t.delivery} IN ('attempted','sent','failed')`),
]);

export const printerObservations = pgTable("printer_observations", {
  printerId: uuid("printer_id").primaryKey().references(() => workspacePrinters.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  status: jsonb("status").$type<PrinterStatus>(),
  polledAt: timestamp("polled_at", { withTimezone: true }),
  lastGood: jsonb("last_good").$type<PrinterStatus>(),
  lastGoodAt: timestamp("last_good_at", { withTimezone: true }),
  activeJobId: uuid("active_job_id"),
  nextPollAt: timestamp("next_poll_at", { withTimezone: true }).notNull().defaultNow(),
  lease: uuid("lease"),
}, t => [index("printer_observations_due_idx").on(t.orgId, t.nextPollAt)]);

export const printerJobs = pgTable("printer_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  printerId: uuid("printer_id").notNull().references(() => workspacePrinters.id, { onDelete: "cascade" }),
  deviceKey: text("device_key").notNull(),
  observedLive: boolean("observed_live").notNull().default(true),
  filename: text("filename"),
  state: text("state").$type<WorkshopJob["state"]>().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  setup: jsonb("setup").$type<WorkshopProfile>().notNull().default({}),
  queueId: uuid("queue_id"),
  confirmedPlan: jsonb("confirmed_plan").$type<PlatePlan>(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  outcome: text("outcome").$type<NonNullable<WorkshopJob["outcome"]>>(),
}, t => [
  uniqueIndex("printer_jobs_identity_idx").on(t.orgId, t.printerId, t.deviceKey),
  index("printer_jobs_recent_idx").on(t.orgId, t.printerId, t.startedAt.desc()),
]);

export const printerAlertSettings = pgTable("printer_alert_settings", {
  orgId: uuid("org_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  settings: jsonb("settings").$type<AlertSettings>().notNull(),
});

export const printerIncidents = pgTable("printer_incidents", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").$type<AlertKind>().notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  mutedUntil: timestamp("muted_until", { withTimezone: true }),
}, t => [
  uniqueIndex("printer_incidents_org_id_id_key").on(t.orgId, t.id),
  index("printer_incidents_open").on(t.orgId, t.openedAt.desc()).where(sql`${t.acknowledgedAt} IS NULL`),
  check("printer_incidents_kind_check", sql`${t.kind} IN ('paused','runout','error','offline','complete')`),
]);

export const printerEvents = pgTable("printer_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  printerId: uuid("printer_id").notNull().references(() => workspacePrinters.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").references(() => printerJobs.id, { onDelete: "set null" }),
  filename: text("filename"),
  kind: text("kind").$type<TimelineKind>().notNull(),
  happenedAt: timestamp("happened_at", { withTimezone: true }).notNull(),
  pollOrder: integer("poll_order").notNull().default(0),
  incidentId: uuid("incident_id"),
  eventKey: text("event_key").notNull(),
}, t => [
  uniqueIndex("printer_events_org_printer_key").on(t.orgId, t.printerId, t.eventKey),
  foreignKey({ columns: [t.orgId, t.incidentId],
    foreignColumns: [printerIncidents.orgId, printerIncidents.id] }),
  index("printer_events_timeline").on(t.orgId, t.printerId, t.happenedAt.desc()),
  index("printer_events_incident").on(t.orgId, t.incidentId).where(sql`${t.incidentId} IS NOT NULL`),
  check("printer_events_kind_check",
    sql`${t.kind} IN ('paused','runout','error','offline','complete','started','resumed','reconnected','unknown')`),
]);

export const alertDeliveryPreferences = pgTable("alert_delivery_preferences", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  channels: jsonb("channels").$type<AlertChannel[]>().notNull().default([]),
}, t => [primaryKey({ columns: [t.orgId, t.userId] })]);

export const alertPushSubscriptions = pgTable("alert_push_subscriptions", {
  id: uuid("id").defaultRandom().notNull(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  subscription: jsonb("subscription").$type<{ endpoint: string; keys: { p256dh: string; auth: string } }>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.orgId, t.id] }),
  uniqueIndex("alert_push_subscriptions_org_user_endpoint").on(t.orgId, t.userId, t.endpoint),
]);

export const alertDeliveryOutbox = pgTable("alert_delivery_outbox", {
  id: uuid("id").defaultRandom().notNull(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  incidentId: uuid("incident_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  channel: text("channel").$type<AlertChannel>().notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  state: text("state").$type<"pending" | "attempted" | "failed" | "suppressed">().notNull().default("pending"),
}, t => [
  primaryKey({ columns: [t.orgId, t.id] }),
  uniqueIndex("alert_delivery_outbox_org_incident_user_channel").on(t.orgId, t.incidentId, t.userId, t.channel),
  foreignKey({ columns: [t.orgId, t.incidentId],
    foreignColumns: [printerIncidents.orgId, printerIncidents.id] }).onDelete("cascade"),
  index("alert_delivery_due").on(t.orgId, t.dueAt).where(sql`${t.state} = 'pending'`),
  check("alert_delivery_outbox_channel_check", sql`${t.channel} IN ('push','email','message','webhook')`),
  check("alert_delivery_outbox_state_check", sql`${t.state} IN ('pending','attempted','failed','suppressed')`),
]);

export const workshopCameras = pgTable("workshop_cameras", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  printerId: uuid("printer_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  record: boolean("record").notNull().default(false),
  imageCheck: boolean("image_check").notNull().default(false),
  membersCanView: boolean("members_can_view").notNull().default(false),
  retentionHours: integer("retention_hours").notNull().default(24),
}, t => [
  primaryKey({ columns: [t.orgId, t.printerId] }),
  foreignKey({ columns: [t.orgId, t.printerId],
    foreignColumns: [workspacePrinters.orgId, workspacePrinters.id] }).onDelete("cascade"),
  check("workshop_cameras_retention_hours_check", sql`${t.retentionHours} BETWEEN 1 AND 168`),
]);

export const workshopCameraFrames = pgTable("workshop_camera_frames", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull(),
  printerId: uuid("printer_id").notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
  jobId: uuid("job_id").references(() => printerJobs.id, { onDelete: "set null" }),
  progress: real("progress"),
  layer: integer("layer"),
  contentType: text("content_type").$type<"image/jpeg" | "image/png" | "image/webp">().notNull(),
  bytes: pgBytes("bytes").notNull(),
}, t => [
  foreignKey({ columns: [t.orgId, t.printerId],
    foreignColumns: [workshopCameras.orgId, workshopCameras.printerId] }).onDelete("cascade"),
  index("workshop_camera_frames_recent").on(t.orgId, t.printerId, t.capturedAt.desc()),
  check("workshop_camera_frames_content_type_check",
    sql`${t.contentType} IN ('image/jpeg','image/png','image/webp')`),
  check("workshop_camera_frames_bytes_check", sql`octet_length(${t.bytes}) <= 1048576`),
]);

export const workspaceProviderKeys = pgTable("workspace_provider_keys", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  provider: text("provider").$type<WorkspaceKeyProvider>().notNull(),
  encryptedKey: text("encrypted_key").notNull(),
}, (t) => [
  primaryKey({ columns: [t.orgId, t.provider] }),
  check("workspace_provider_keys_provider_check", sql`${t.provider} IN ('anthropic', 'gemini', 'openai', 'openrouter')`),
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  activeOrganizationId: uuid("active_organization_id"),
});

export const accounts = pgTable("accounts", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const verifications = pgTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const organizations = pgTable("organizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  isPersonal: boolean("is_personal").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: membershipRoleEnum("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("memberships_org_user_uidx").on(t.orgId, t.userId)],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(["read", "write"]),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("api_keys_org_idx").on(t.orgId)],
);

export const ssoProviders = pgTable("sso_providers", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
  providerType: text("provider_type").notNull(), // oidc | proxy_headers
  displayName: text("display_name").notNull(),
  issuerUrl: text("issuer_url"),
  clientId: text("client_id"),
  configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// =============================================================================
// Storage Sources & Virtual File/Archive Graph
// =============================================================================

export const storageSources = pgTable(
  "storage_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: storageSourceKindEnum("kind").notNull(),
    isManagedInbox: boolean("is_managed_inbox").notNull().default(false),
    configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull().default({}),
    scanScheduleCron: text("scan_schedule_cron"),
    aiOptIn: boolean("ai_opt_in").notNull().default(false),
    aiConfigJson: jsonb("ai_config_json").$type<Record<string, unknown>>().notNull().default({}),
    nasRunId: uuid("nas_run_id"),
    lastScannedAt: timestamp("last_scanned_at", { withTimezone: true }),
    fileCount: integer("file_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("storage_sources_org_idx").on(t.orgId),
    uniqueIndex("nas_sync_library_name").on(t.orgId, t.name)
      .where(sql`${t.kind} = 'local_ro' AND ${t.configJson} @> '{"nasSync":true}'`),
  ],
);

export const fileEntries = pgTable(
  "file_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    storageSourceId: uuid("storage_source_id")
      .notNull()
      .references(() => storageSources.id, { onDelete: "cascade" }),
    parentArchiveId: uuid("parent_archive_id"),
    relativePath: text("relative_path").notNull(),
    innerPath: text("inner_path"),
    filename: text("filename").notNull(),
    format: text("format").notNull(),
    category: text("category").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    compressedSize: bigint("compressed_size", { mode: "number" }),
    byteOffset: bigint("byte_offset", { mode: "number" }),
    sha256: text("sha256"),
    dimensionsMm: jsonb("dimensions_mm").$type<DimensionsMm | null>(),
    plateCount: integer("plate_count"),
    thumbnailKey: text("thumbnail_key"),
    webGlbKey: text("web_glb_key"),
    extractedMetaJson: jsonb("extracted_meta_json").$type<ExtractedMeta>().notNull().default({}),
    licenseSpdx: text("license_spdx").notNull().default("UNKNOWN"),
    usageRights: text("usage_rights").notNull().default("unverified"),
    rightsHolder: text("rights_holder"),
    licenseGrantUrl: text("license_grant_url"),
    licenseExpiresAt: timestamp("license_expires_at", { withTimezone: true }),
    commercialPrintsAllowed: boolean("commercial_prints_allowed"),
    creatorId: uuid("creator_id").references((): AnyPgColumn => creators.id, { onDelete: "set null" }),
    trashState: text("trash_state").$type<"trashing" | "trashed" | "restoring">(),
    isHidden: boolean("is_hidden").notNull().default(false),
    mtimeMs: bigint("mtime_ms", { mode: "number" }),
    nasSeenIn: uuid("nas_seen_in"),
    relinkShadow: boolean("relink_shadow").notNull().default(false),
    nasMissing: boolean("nas_missing").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("file_entries_org_idx").on(t.orgId),
    index("file_entries_org_creator_idx").on(t.orgId, t.creatorId),
    index("file_entries_source_idx").on(t.storageSourceId),
    index("file_entries_parent_archive_idx").on(t.parentArchiveId),
    index("file_entries_format_idx").on(t.orgId, t.format),
    index("file_entries_sha256_idx").on(t.orgId, t.sha256),
    uniqueIndex("file_entries_unique_path_uidx").on(
      t.orgId,
      t.storageSourceId,
      t.relativePath,
      sql`COALESCE(${t.innerPath}, '')`,
    ).where(sql`NOT ${t.relinkShadow}`),
  ],
);

// =============================================================================
// Geometry Fingerprints & 7-Stage Duplicate Detection (Milestone 2 ready)
// =============================================================================

export const geometryFingerprints = pgTable(
  "geometry_fingerprints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id")
      .notNull()
      .references(() => fileEntries.id, { onDelete: "cascade" })
      .unique(),
    canonicalMeshHash: text("canonical_mesh_hash"),
    shapeVector: pgVector("shape_vector", { dimensions: 128 }),
    triCount: integer("tri_count"),
    volumeMm3: doublePrecision("volume_mm3"),
    bboxRatios: jsonb("bbox_ratios").$type<[number, number, number] | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("geometry_fingerprints_org_idx").on(t.orgId),
    index("geometry_fingerprints_canonical_idx").on(t.orgId, t.canonicalMeshHash),
  ],
);

export const duplicateGroups = pgTable(
  "duplicate_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    matchStage: integer("match_stage").notNull(),
    confidence: doublePrecision("confidence").notNull(),
    resolutionStatus: text("resolution_status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("duplicate_groups_org_idx").on(t.orgId)],
);

export const duplicateGroupItems = pgTable(
  "duplicate_group_items",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => duplicateGroups.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id")
      .notNull()
      .references(() => fileEntries.id, { onDelete: "cascade" }),
    isPrimary: boolean("is_primary").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.fileEntryId] })],
);

// =============================================================================
// Organization: Creators, Model Sets, Tags, Collections, AI Enrichments
// =============================================================================

export const creators = pgTable(
  "creators",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    websiteUrl: text("website_url"),
    notes: text("notes"),
    commercialMembershipStatus: text("commercial_membership_status").notNull().default("none"),
    commercialTierName: text("commercial_tier_name"),
    commercialExpiresAt: timestamp("commercial_expires_at", { withTimezone: true }),
    commercialTermsUrl: text("commercial_terms_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("creators_org_name_uidx").on(t.orgId, t.name),
    uniqueIndex("creators_org_id_uidx").on(t.orgId, t.id),
  ],
);

export const creatorLinks = pgTable("creator_links", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  firstCreatorId: uuid("first_creator_id").notNull(),
  secondCreatorId: uuid("second_creator_id").notNull(),
  source: text("source").$type<"manual" | "jev">().notNull(),
}, (t) => [
  primaryKey({ columns: [t.orgId, t.firstCreatorId, t.secondCreatorId] }),
  index("creator_links_second_idx").on(t.orgId, t.secondCreatorId),
  foreignKey({ columns: [t.orgId, t.firstCreatorId], foreignColumns: [creators.orgId, creators.id] }).onDelete("cascade"),
  foreignKey({ columns: [t.orgId, t.secondCreatorId], foreignColumns: [creators.orgId, creators.id] }).onDelete("cascade"),
  check("creator_links_ordered_pair", sql`${t.firstCreatorId} < ${t.secondCreatorId}`),
  check("creator_links_source_check", sql`${t.source} IN ('manual', 'jev')`),
]);

export const modelSets = pgTable(
  "model_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    creatorId: uuid("creator_id").references(() => creators.id, { onDelete: "set null" }),
    coverThumbnailKey: text("cover_thumbnail_key"),
    sourceUrl: text("source_url"),
    patreonPostDate: text("patreon_post_date"),
    linkedModelSetId: uuid("linked_model_set_id"),
    licenseSpdx: text("license_spdx").notNull().default("UNKNOWN"),
    usageRights: text("usage_rights").notNull().default("unverified"),
    rightsHolder: text("rights_holder"),
    licenseGrantUrl: text("license_grant_url"),
    licenseExpiresAt: timestamp("license_expires_at", { withTimezone: true }),
    commercialPrintsAllowed: boolean("commercial_prints_allowed"),
    attributionRequired: boolean("attribution_required").notNull().default(false),
    sourceTermsUrl: text("source_terms_url"),
    notes: text("notes"),
    cadProjectId: text("cad_project_id"),
    cadRevisionId: text("cad_revision_id"),
    cadParentRevisionId: text("cad_parent_revision_id"),
    cadEngine: text("cad_engine"),
    cadMetadataJson: jsonb("cad_metadata_json").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("model_sets_org_id_key").on(t.orgId, t.id),
    index("model_sets_org_idx").on(t.orgId),
    index("model_sets_commercial_idx").on(t.orgId, t.commercialPrintsAllowed),
    index("model_sets_cad_project_idx").on(t.orgId, t.cadProjectId),
  ],
);

export const ingestIdempotencyKeys = pgTable(
  "ingest_idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    modelSetId: uuid("model_set_id")
      .notNull()
      .references(() => modelSets.id, { onDelete: "cascade" }),
    responseJson: jsonb("response_json").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ingest_idempotency_keys_org_key_uidx").on(t.orgId, t.idempotencyKey),
    index("ingest_idempotency_keys_org_idx").on(t.orgId),
  ],
);

export const tusUploads = pgTable(
  "tus_uploads",
  {
    id: text("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    storageSourceId: uuid("storage_source_id")
      .notNull()
      .references(() => storageSources.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    relativePath: text("relative_path").notNull(),
    uploadLength: bigint("upload_length", { mode: "number" }).notNull(),
    uploadOffset: bigint("upload_offset", { mode: "number" }).notNull().default(0),
    sha256: text("sha256"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    captureModelSetId: uuid("capture_model_set_id").references(() => modelSets.id, { onDelete: "set null" }),
    captureBatchId: uuid("capture_batch_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("tus_uploads_org_idx").on(t.orgId),
    index("tus_uploads_capture_batch_idx").on(t.orgId, t.userId, t.captureBatchId)
      .where(sql`${t.captureBatchId} IS NOT NULL`),
  ],
);

export const gcodeRevisions = pgTable("gcode_revisions", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  modelSetId: uuid("model_set_id").notNull().references(() => modelSets.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  fileEntryId: uuid("file_entry_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
  sourceFileEntryId: uuid("source_file_entry_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(),
  sourceSha256: text("source_sha256").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.orgId, t.modelSetId, t.version] }),
  uniqueIndex("gcode_revision_link").on(t.orgId, t.modelSetId, t.fileEntryId, t.sourceFileEntryId, t.sha256, t.sourceSha256),
]);

export const modelSetItems = pgTable(
  "model_set_items",
  {
    modelSetId: uuid("model_set_id")
      .notNull()
      .references(() => modelSets.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id")
      .notNull()
      .references(() => fileEntries.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
    role: text("role").notNull().default("part"),
  },
  (t) => [primaryKey({ columns: [t.modelSetId, t.fileEntryId] })],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("tags_org_name_uidx").on(t.orgId, t.name)],
);

export const fileEntryTags = pgTable(
  "file_entry_tags",
  {
    fileEntryId: uuid("file_entry_id")
      .notNull()
      .references(() => fileEntries.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.fileEntryId, t.tagId] })],
);

export const modelSetTags = pgTable(
  "model_set_tags",
  {
    modelSetId: uuid("model_set_id")
      .notNull()
      .references(() => modelSets.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.modelSetId, t.tagId] })],
);

export const collections = pgTable(
  "collections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    isSmart: boolean("is_smart").notNull().default(false),
    filterAstJson: jsonb("filter_ast_json").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("collections_org_idx").on(t.orgId)],
);

export const aiEnrichments = pgTable(
  "ai_enrichments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id").references(() => fileEntries.id, { onDelete: "cascade" }),
    modelSetId: uuid("model_set_id").references(() => modelSets.id, { onDelete: "cascade" }),
    description: text("description"),
    suggestedTags: jsonb("suggested_tags").$type<string[]>().notNull().default([]),
    embedding: pgVector("embedding"),
    searchSourceHash: text("search_source_hash"),
    visionSourceSha256: text("vision_source_sha256"),
    licenseReview: jsonb("license_review").$type<Record<string, unknown>>(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ai_enrichments_org_idx").on(t.orgId),
    uniqueIndex("ai_enrichments_search_file_idx").on(t.orgId, t.provider, t.model, t.fileEntryId)
      .where(sql`${t.searchSourceHash} IS NOT NULL`),
    uniqueIndex("ai_enrichments_vision_file_idx").on(t.orgId, t.fileEntryId, t.provider, t.model)
      .where(sql`${t.visionSourceSha256} IS NOT NULL`),
  ],
);

// =============================================================================
// Workshop, Print Queue, Filaments & Integrations (Milestone 3 ready)
// =============================================================================

export const filaments = pgTable(
  "filaments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    brand: text("brand").notNull(),
    material: text("material").notNull(),
    colorName: text("color_name").notNull(),
    colorHex: text("color_hex").notNull(),
    remainingGrams: doublePrecision("remaining_grams"),
    stockEpoch: uuid("stock_epoch").notNull().defaultRandom(),
    stockVersion: uuid("stock_version").notNull().defaultRandom(),
    kind: text("kind").$type<"spool" | "bulk">().notNull().default("spool"),
    storage: text("storage"),
    tareGrams: doublePrecision("tare_grams"),
    pricePerKg: doublePrecision("price_per_kg"),
    currency: text("currency"),
    preset: text("preset"),
    lowStockGrams: doublePrecision("low_stock_grams"),
    shopping: boolean("shopping").notNull().default(false),
    dried: jsonb("dried").$type<string[]>().notNull().default([]),
    location: jsonb("location").$type<SpoolLocation>(),
    locationVersion: uuid("location_version"),
    inventoryProvider: text("inventory_provider").$type<InventoryKind>(),
    spoolmanSource: text("spoolman_source"),
    spoolmanId: integer("spoolman_id"),
    spoolmanMissing: boolean("spoolman_missing").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("filaments_inventory_provider_check", sql`${t.inventoryProvider} IN ('spoolman', 'filaman')`),
    index("filaments_org_idx").on(t.orgId),
    uniqueIndex("filaments_spoolman_key").on(t.orgId, t.spoolmanSource, t.spoolmanId),
  ],
);

export const printBatches = pgTable(
  "print_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("print_batches_org_name_unique").on(t.orgId, t.name)],
);

export const plateFilaments = pgTable(
  "plate_filaments",
  {
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
    plateIndex: integer("plate_index").notNull(),
    slotIndex: integer("slot_index").notNull(),
    filamentId: uuid("filament_id").notNull().references(() => filaments.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.fileEntryId, t.plateIndex, t.slotIndex] }),
    index("plate_filaments_filament_idx").on(t.filamentId),
  ],
);

export const printQueueItems = pgTable(
  "print_queue_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    batchId: uuid("batch_id").references(() => printBatches.id, { onDelete: "set null" }),
    filamentId: uuid("filament_id").references(() => filaments.id, { onDelete: "set null" }),
    modelSetId: uuid("model_set_id").references(() => modelSets.id, { onDelete: "set null" }),
    fileEntryId: uuid("file_entry_id").references(() => fileEntries.id, { onDelete: "set null" }),
    quantity: integer("quantity").notNull().default(1),
    completedCount: integer("completed_count").notNull().default(0),
    dispatchVersion: uuid("dispatch_version").notNull().defaultRandom(),
    dispatchPrinterId: uuid("dispatch_printer_id"),
    dispatchPrinterName: text("dispatch_printer_name"),
    dispatchState: text("dispatch_state").$type<"sending" | "unknown" | "started">(),
    dispatchAt: timestamp("dispatch_at", { withTimezone: true }),
    status: text("status").notNull().default("queued"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("print_queue_items_org_idx").on(t.orgId),
    index("print_queue_items_batch_idx").on(t.batchId),
    uniqueIndex("print_queue_dispatch_printer").on(t.orgId, t.dispatchPrinterId).where(sql`${t.dispatchState} IS NOT NULL`),
    check("print_queue_items_dispatch_state_check", sql`${t.dispatchState} IN ('sending', 'unknown', 'started')`),
  ],
);

export const platePlans = pgTable("plate_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  queueId: uuid("queue_id").notNull().references(() => printQueueItems.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id").notNull(),
  plateIndex: integer("plate_index").notNull(),
  position: integer("position").notNull(),
  version: uuid("version").notNull().defaultRandom(),
  plan: jsonb("plan").$type<PlatePlan>().notNull(),
  evidence: jsonb("evidence").$type<PlateEvidence>(),
}, t => [uniqueIndex("plate_plans_key").on(t.orgId, t.queueId, t.sourceId, t.plateIndex)]);

export const platePresets = pgTable("plate_presets", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  setup: jsonb("setup").$type<PlateSetup>().notNull(),
}, t => [primaryKey({ columns: [t.orgId, t.name] })]);

export const runNotes = pgTable("run_notes", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  runKey: text("run_key").notNull(),
  version: uuid("version").defaultRandom().notNull(),
  note: jsonb("note").$type<import("@enmesh/shared").JournalNote>().notNull(),
}, t => [primaryKey({ columns: [t.orgId, t.runKey] })]);

export const runPhotos = pgTable("run_photos", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  runKey: text("run_key").notNull(),
  id: uuid("id").primaryKey().defaultRandom(),
  bytes: pgBytes("bytes").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("run_photos_source").on(t.orgId, t.runKey)]);

export const printRuns = pgTable(
  "print_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    modelSetId: uuid("model_set_id").references(() => modelSets.id, { onDelete: "set null" }),
    fileEntryId: uuid("file_entry_id").references(() => fileEntries.id, { onDelete: "set null" }),
    status: text("status").notNull(), // succeeded | failed | cancelled
    filamentId: uuid("filament_id").references(() => filaments.id, { onDelete: "set null" }),
    filamentGrams: doublePrecision("filament_grams"),
    durationSeconds: integer("duration_seconds"),
    printerName: text("printer_name"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("print_runs_org_idx").on(t.orgId),
    index("print_runs_org_model_idx").on(t.orgId, t.modelSetId),
    index("print_runs_org_file_idx").on(t.orgId, t.fileEntryId),
  ],
);

export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // printbuddy | enmesh_studio | spoolman
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("integration_connections_org_idx").on(t.orgId)],
);

// =============================================================================
// PostgreSQL-Only Job Queue (Zero Redis — SKIP LOCKED + LISTEN/NOTIFY)
// =============================================================================

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(), // scan_storage_source | process_geometry | extract_archive_member
    lane: jobLaneEnum("lane").notNull().default("ingest"),
    priority: integer("priority").notNull().default(100),
    payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull().default({}),
    status: jobStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    progress: integer("progress").notNull().default(0),
    progressMessage: text("progress_message"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("jobs_claim_idx").on(t.status, t.lane, t.priority, t.runAfter),
    index("jobs_org_idx").on(t.orgId, t.createdAt),
  ],
);

export const slicerDownloadTokens = pgTable(
  "slicer_download_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    fileEntryId: uuid("file_entry_id")
      .notNull()
      .references(() => fileEntries.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    requestedFormat: text("requested_format"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("slicer_download_tokens_org_file_idx").on(t.orgId, t.fileEntryId),
    index("slicer_download_tokens_expires_idx").on(t.expiresAt),
  ],
);

export const guideSources = pgTable("guide_sources", {
  orgId: uuid("org_id").notNull(),
  modelSetId: uuid("model_set_id").notNull(),
  version: integer("version").notNull(),
  section: text("section").notNull(),
  source: jsonb("source").$type<import("@enmesh/shared").GuideSource>().notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [
  primaryKey({ columns: [t.orgId, t.modelSetId, t.version] }),
  foreignKey({ columns: [t.orgId, t.modelSetId], foreignColumns: [modelSets.orgId, modelSets.id] }).onDelete("cascade"),
]);

export const namedBuilds = pgTable("named_builds", {
  orgId: uuid("org_id").notNull(),
  modelSetId: uuid("model_set_id").notNull(),
  id: uuid("id").notNull(),
  revision: integer("revision").notNull(),
  plan: jsonb("plan").$type<import("@enmesh/shared").BuildPlan>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [
  primaryKey({ columns: [t.orgId, t.modelSetId, t.id] }),
  foreignKey({ columns: [t.orgId, t.modelSetId], foreignColumns: [modelSets.orgId, modelSets.id] }).onDelete("cascade"),
  uniqueIndex("named_build_name").on(t.orgId, t.modelSetId, sql`lower(${t.plan}->>'name')`),
]);

export const buildAttempts = pgTable("build_attempts", {
  orgId: uuid("org_id").notNull(),
  modelSetId: uuid("model_set_id").notNull(),
  buildId: uuid("build_id").notNull(),
  id: uuid("id").notNull().defaultRandom(),
  queueId: uuid("queue_id").notNull(),
  number: integer("number").notNull().default(1),
  fileId: uuid("file_id").notNull(),
  plate: text("plate").notNull(),
  copies: integer("copies").notNull(),
  outputs: jsonb("outputs").$type<import("@enmesh/shared").Output[]>().notNull(),
  materials: jsonb("materials").$type<import("@enmesh/shared").AttemptMaterials>(),
  usable: jsonb("usable").$type<import("@enmesh/shared").Attempt["usable"]>().notNull().default([]),
  status: text("status").$type<import("@enmesh/shared").Attempt["status"]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [
  primaryKey({ columns: [t.orgId, t.id] }),
  foreignKey({ columns: [t.orgId, t.modelSetId, t.buildId],
    foreignColumns: [namedBuilds.orgId, namedBuilds.modelSetId, namedBuilds.id] }).onDelete("cascade"),
  uniqueIndex("build_attempts_number").on(t.orgId, t.queueId, t.number),
  index("build_attempts_project").on(t.orgId, t.modelSetId, t.buildId),
]);

export const printventoryRecords = pgTable("printventory_records", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  fileId: uuid("file_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
  batchId: uuid("batch_id").notNull(),
  format: text("format").notNull(),
  record: jsonb("record").$type<import("@enmesh/shared").PrintventoryRecord>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.orgId, t.fileId] }),
  check("printventory_records_format_check", sql`${t.format} IN ('backup', 'json', 'printstash', 'manyfold', 'csv')`),
  index("printventory_batch").on(t.orgId, t.batchId),
]);

export const printventoryWorkshop = pgTable("printventory_workshop", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  fingerprint: text("fingerprint").notNull(),
  record: jsonb("record").$type<import("@enmesh/shared").WorkshopRecord>().notNull(),
  collectionId: uuid("collection_id").references(() => collections.id, { onDelete: "set null" }),
  filamentId: uuid("filament_id").references(() => filaments.id, { onDelete: "set null" }),
  printerId: uuid("printer_id").references(() => workspacePrinters.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("printventory_workshop_identity").on(t.orgId, t.fingerprint)]);

export const libraryRelinks = pgTable("library_relinks", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  originalId: uuid("original_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
  targetId: uuid("target_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
  originalLibrary: uuid("original_library").notNull().references(() => storageSources.id),
  originalPath: text("original_path").notNull(),
  originalMtime: bigint("original_mtime", { mode: "number" }),
  sha256: text("sha256").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex("library_relinks_org_id_target_id_key").on(t.orgId, t.targetId),
  index("library_relinks_original_idx").on(t.orgId, t.originalId),
]);

export const hardwareStock = pgTable("hardware_stock", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  onHand: integer("on_hand").notNull(),
  revision: integer("revision").notNull().default(1),
}, t => [
  uniqueIndex("hardware_stock_org_id_id_key").on(t.orgId, t.id),
  uniqueIndex("hardware_stock_name").on(t.orgId, sql`lower(${t.name})`),
  check("hardware_stock_on_hand_check", sql`${t.onHand} >= 0`),
]);

export const hardwareRequests = pgTable("hardware_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  position: bigint("position", { mode: "number" }).generatedAlwaysAsIdentity(),
  orgId: uuid("org_id").notNull(),
  stockId: uuid("stock_id").notNull(),
  modelSetId: uuid("model_set_id").notNull(),
  buildId: uuid("build_id").notNull(),
  requirementId: uuid("requirement_id").notNull(),
  item: text("item").notNull(),
  requested: integer("requested").notNull(),
}, t => [
  foreignKey({ columns: [t.orgId, t.stockId], foreignColumns: [hardwareStock.orgId, hardwareStock.id] }).onDelete("cascade"),
  foreignKey({ columns: [t.orgId, t.modelSetId, t.buildId],
    foreignColumns: [namedBuilds.orgId, namedBuilds.modelSetId, namedBuilds.id] }).onDelete("cascade"),
  uniqueIndex("hardware_request_item").on(t.orgId, t.modelSetId, t.buildId, t.requirementId),
  index("hardware_requests_order").on(t.orgId, t.stockId, t.position),
  check("hardware_requests_requested_check", sql`${t.requested} > 0`),
]);

export const hardwareEvents = pgTable("hardware_events", {
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  actorId: text("actor_id").notNull(),
  actor: text("actor").notNull(),
  event: jsonb("event").$type<import("@enmesh/shared").HardwareEvent>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [index("hardware_events_org").on(t.orgId, t.id)]);
