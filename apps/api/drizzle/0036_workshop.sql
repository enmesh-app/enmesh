ALTER TABLE workspace_printers ADD COLUMN workshop jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE workshop_preferences (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
ALTER TABLE workshop_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_preferences
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
