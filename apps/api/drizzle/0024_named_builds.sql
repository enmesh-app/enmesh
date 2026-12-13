CREATE TABLE named_builds (
  org_id uuid NOT NULL,
  model_set_id uuid NOT NULL,
  id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  plan jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, model_set_id, id),
  FOREIGN KEY (org_id, model_set_id) REFERENCES model_sets(org_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX named_build_name ON named_builds(org_id, model_set_id, lower(plan->>'name'));
ALTER TABLE named_builds ENABLE ROW LEVEL SECURITY;
ALTER TABLE named_builds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON named_builds
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
