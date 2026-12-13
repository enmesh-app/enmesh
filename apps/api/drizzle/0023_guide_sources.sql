CREATE UNIQUE INDEX model_sets_org_id_key ON model_sets(org_id, id);
CREATE TABLE guide_sources (
  org_id uuid NOT NULL,
  model_set_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  section text NOT NULL,
  source jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, model_set_id, version),
  FOREIGN KEY (org_id, model_set_id) REFERENCES model_sets(org_id, id) ON DELETE CASCADE
);
ALTER TABLE guide_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE guide_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON guide_sources
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
