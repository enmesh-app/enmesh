CREATE TABLE workspace_provider_keys (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('anthropic', 'gemini', 'openrouter')),
  encrypted_key text NOT NULL,
  PRIMARY KEY (org_id, provider)
);

ALTER TABLE workspace_provider_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_provider_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_provider_keys
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
