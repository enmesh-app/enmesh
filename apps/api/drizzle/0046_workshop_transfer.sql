-- A restored run already has its original facts. Only new prints need a
-- snapshot of the current file and spool.
CREATE OR REPLACE TRIGGER snapshot_manual_run_before
  BEFORE INSERT ON print_runs FOR EACH ROW
  WHEN (NEW.run_snapshot IS NULL) EXECUTE FUNCTION snapshot_manual_run();

-- Import identities and inert printer templates are workspace scoped.
CREATE TABLE workshop_transfer_records (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('profile','spool','queue','run','history')),
  source_id uuid NOT NULL,
  target_id uuid,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, kind, source_id)
);
ALTER TABLE workshop_transfer_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_transfer_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_transfer_records USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
CREATE TABLE workshop_transfer_previews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 digest text NOT NULL,
 plan jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workshop_transfer_previews_org ON workshop_transfer_previews(org_id,created_at);
ALTER TABLE workshop_transfer_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_transfer_previews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_transfer_previews USING (org_id = enmesh_current_org_id())
 WITH CHECK (org_id = enmesh_current_org_id());
