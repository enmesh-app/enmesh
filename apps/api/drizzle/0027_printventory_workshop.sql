CREATE TABLE printventory_workshop (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  record jsonb NOT NULL,
  collection_id uuid REFERENCES collections(id) ON DELETE SET NULL,
  filament_id uuid REFERENCES filaments(id) ON DELETE SET NULL,
  printer_id uuid REFERENCES workspace_printers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX printventory_workshop_identity ON printventory_workshop(org_id, fingerprint);
ALTER TABLE printventory_workshop ENABLE ROW LEVEL SECURITY;
ALTER TABLE printventory_workshop FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printventory_workshop
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
