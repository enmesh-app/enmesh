-- Studio revision ingest provenance, idempotency keys, and Manyfold Tus staging uploads

ALTER TABLE model_sets
  ADD COLUMN IF NOT EXISTS cad_project_id TEXT,
  ADD COLUMN IF NOT EXISTS cad_revision_id TEXT,
  ADD COLUMN IF NOT EXISTS cad_parent_revision_id TEXT,
  ADD COLUMN IF NOT EXISTS cad_engine TEXT,
  ADD COLUMN IF NOT EXISTS cad_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS model_sets_cad_project_idx
  ON model_sets(org_id, cad_project_id)
  WHERE cad_project_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ingest_idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  model_set_id UUID NOT NULL REFERENCES model_sets(id) ON DELETE CASCADE,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS ingest_idempotency_keys_org_idx
  ON ingest_idempotency_keys(org_id);

CREATE TABLE IF NOT EXISTS tus_uploads (
  id TEXT PRIMARY KEY,
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_source_id UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  upload_length BIGINT NOT NULL,
  upload_offset BIGINT NOT NULL DEFAULT 0,
  sha256 TEXT,
  completed_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS tus_uploads_org_idx
  ON tus_uploads(org_id);

ALTER TABLE ingest_idempotency_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON ingest_idempotency_keys;
CREATE POLICY tenant_isolation ON ingest_idempotency_keys
  USING (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id())
  WITH CHECK (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id());

ALTER TABLE tus_uploads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tus_uploads;
CREATE POLICY tenant_isolation ON tus_uploads
  USING (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id())
  WITH CHECK (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id());
