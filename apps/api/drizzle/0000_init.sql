-- Enmesh Milestone 1 Initial Schema (PostgreSQL 17 + pgvector)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

DO $$ BEGIN
  CREATE TYPE storage_source_kind AS ENUM ('s3', 'local_ro', 'local_rw');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE membership_role AS ENUM ('owner', 'admin', 'member', 'viewer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE job_lane AS ENUM ('interactive', 'ingest', 'analysis');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE job_status AS ENUM ('queued', 'running', 'completed', 'failed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  image TEXT,
  is_instance_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  is_personal BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address TEXT,
  user_agent TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at TIMESTAMPTZ,
  refresh_token_expires_at TIMESTAMPTZ,
  scope TEXT,
  password TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS verifications (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role membership_role NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes JSONB NOT NULL DEFAULT '["read","write"]'::jsonb,
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS api_keys_org_idx ON api_keys(org_id);

CREATE TABLE IF NOT EXISTS sso_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  provider_type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  issuer_url TEXT,
  client_id TEXT,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS storage_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind storage_source_kind NOT NULL,
  is_managed_inbox BOOLEAN NOT NULL DEFAULT FALSE,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  scan_schedule_cron TEXT,
  ai_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  ai_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_scanned_at TIMESTAMPTZ,
  file_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS storage_sources_org_idx ON storage_sources(org_id);

CREATE TABLE IF NOT EXISTS file_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  storage_source_id UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
  parent_archive_id UUID REFERENCES file_entries(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  inner_path TEXT,
  filename TEXT NOT NULL,
  format TEXT NOT NULL,
  category TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  compressed_size BIGINT,
  byte_offset BIGINT,
  sha256 TEXT,
  dimensions_mm JSONB,
  plate_count INTEGER,
  thumbnail_key TEXT,
  web_glb_key TEXT,
  extracted_meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  license_spdx TEXT NOT NULL DEFAULT 'UNKNOWN',
  commercial_prints_allowed BOOLEAN,
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  mtime_ms BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS file_entries_org_idx ON file_entries(org_id);
CREATE INDEX IF NOT EXISTS file_entries_source_idx ON file_entries(storage_source_id);
CREATE INDEX IF NOT EXISTS file_entries_parent_archive_idx ON file_entries(parent_archive_id);
CREATE INDEX IF NOT EXISTS file_entries_format_idx ON file_entries(org_id, format);
CREATE INDEX IF NOT EXISTS file_entries_sha256_idx ON file_entries(org_id, sha256);
CREATE UNIQUE INDEX IF NOT EXISTS file_entries_unique_path_uidx
  ON file_entries(org_id, storage_source_id, relative_path, COALESCE(inner_path, ''));
CREATE INDEX IF NOT EXISTS file_entries_fts_idx
  ON file_entries USING GIN (to_tsvector('english', filename || ' ' || relative_path || ' ' || COALESCE(inner_path, '')));

CREATE TABLE IF NOT EXISTS geometry_fingerprints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_entry_id UUID NOT NULL UNIQUE REFERENCES file_entries(id) ON DELETE CASCADE,
  canonical_mesh_hash TEXT,
  shape_vector vector(128),
  tri_count INTEGER,
  volume_mm3 DOUBLE PRECISION,
  bbox_ratios JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS geometry_fingerprints_org_idx ON geometry_fingerprints(org_id);
CREATE INDEX IF NOT EXISTS geometry_fingerprints_canonical_idx ON geometry_fingerprints(org_id, canonical_mesh_hash);
CREATE INDEX IF NOT EXISTS geometry_fingerprints_hnsw_idx
  ON geometry_fingerprints USING hnsw (shape_vector vector_cosine_ops);

CREATE TABLE IF NOT EXISTS duplicate_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  match_stage INTEGER NOT NULL,
  confidence DOUBLE PRECISION NOT NULL,
  resolution_status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS duplicate_groups_org_idx ON duplicate_groups(org_id);

CREATE TABLE IF NOT EXISTS duplicate_group_items (
  group_id UUID NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
  file_entry_id UUID NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (group_id, file_entry_id)
);

CREATE TABLE IF NOT EXISTS creators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  website_url TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS model_sets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  creator_id UUID REFERENCES creators(id) ON DELETE SET NULL,
  cover_thumbnail_key TEXT,
  source_url TEXT,
  license_spdx TEXT NOT NULL DEFAULT 'UNKNOWN',
  commercial_prints_allowed BOOLEAN,
  attribution_required BOOLEAN NOT NULL DEFAULT FALSE,
  source_terms_url TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS model_sets_org_idx ON model_sets(org_id);
CREATE INDEX IF NOT EXISTS model_sets_commercial_idx ON model_sets(org_id, commercial_prints_allowed);

CREATE TABLE IF NOT EXISTS model_set_items (
  model_set_id UUID NOT NULL REFERENCES model_sets(id) ON DELETE CASCADE,
  file_entry_id UUID NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'part',
  PRIMARY KEY (model_set_id, file_entry_id)
);

CREATE TABLE IF NOT EXISTS tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS file_entry_tags (
  file_entry_id UUID NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (file_entry_id, tag_id)
);

CREATE TABLE IF NOT EXISTS model_set_tags (
  model_set_id UUID NOT NULL REFERENCES model_sets(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (model_set_id, tag_id)
);

CREATE TABLE IF NOT EXISTS collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  is_smart BOOLEAN NOT NULL DEFAULT FALSE,
  filter_ast_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS collections_org_idx ON collections(org_id);

CREATE TABLE IF NOT EXISTS ai_enrichments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_entry_id UUID REFERENCES file_entries(id) ON DELETE CASCADE,
  model_set_id UUID REFERENCES model_sets(id) ON DELETE CASCADE,
  description TEXT,
  suggested_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  embedding vector(1536),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_enrichments_org_idx ON ai_enrichments(org_id);

CREATE TABLE IF NOT EXISTS filaments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand TEXT NOT NULL,
  material TEXT NOT NULL,
  color_name TEXT NOT NULL,
  color_hex TEXT NOT NULL,
  remaining_grams DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS filaments_org_idx ON filaments(org_id);

CREATE TABLE IF NOT EXISTS print_queue_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  batch_name TEXT,
  model_set_id UUID REFERENCES model_sets(id) ON DELETE SET NULL,
  file_entry_id UUID REFERENCES file_entries(id) ON DELETE SET NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  completed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS print_queue_items_org_idx ON print_queue_items(org_id);

CREATE TABLE IF NOT EXISTS print_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  model_set_id UUID REFERENCES model_sets(id) ON DELETE SET NULL,
  file_entry_id UUID REFERENCES file_entries(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  filament_grams DOUBLE PRECISION,
  duration_seconds INTEGER,
  printer_name TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS print_runs_org_idx ON print_runs(org_id);

CREATE TABLE IF NOT EXISTS integration_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS integration_connections_org_idx ON integration_connections(org_id);

CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  lane job_lane NOT NULL DEFAULT 'ingest',
  priority INTEGER NOT NULL DEFAULT 100,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status job_status NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  progress INTEGER NOT NULL DEFAULT 0,
  progress_message TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS jobs_claim_idx ON jobs(status, lane, priority, run_after);
CREATE INDEX IF NOT EXISTS jobs_org_idx ON jobs(org_id, created_at DESC);
