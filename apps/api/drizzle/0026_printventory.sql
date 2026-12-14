-- Keep source history separate from editable catalog metadata and live print runs.
CREATE TABLE printventory_records (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('backup','json')),
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, file_id)
);
CREATE INDEX printventory_batch ON printventory_records(org_id, batch_id);
ALTER TABLE printventory_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE printventory_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printventory_records
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
