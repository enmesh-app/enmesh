CREATE TABLE workspace_printers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('moonraker')),
  origin text NOT NULL,
  encrypted_key text
);
CREATE UNIQUE INDEX workspace_printers_origin ON workspace_printers (org_id, origin);
ALTER TABLE workspace_printers ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_printers
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
