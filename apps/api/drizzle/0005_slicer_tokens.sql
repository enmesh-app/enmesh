-- Short-lived single-use signed download tokens for desktop slicer URI handoffs (#35)

CREATE TABLE IF NOT EXISTS slicer_download_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_entry_id UUID NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  requested_format TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS slicer_download_tokens_org_file_idx
  ON slicer_download_tokens(org_id, file_entry_id);

CREATE INDEX IF NOT EXISTS slicer_download_tokens_expires_idx
  ON slicer_download_tokens(expires_at);

ALTER TABLE slicer_download_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON slicer_download_tokens;
CREATE POLICY tenant_isolation ON slicer_download_tokens
  USING (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id())
  WITH CHECK (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id());
