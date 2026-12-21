-- Keep a reviewed setup even if a referenced spool or file disappears.
-- The queue owns the plan. A plate is a recipe, never a dispatch record.
CREATE TABLE plate_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL REFERENCES print_queue_items(id) ON DELETE CASCADE,
  source_id uuid NOT NULL,
  plate_index integer NOT NULL,
  position integer NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  plan jsonb NOT NULL,
  evidence jsonb
);
CREATE UNIQUE INDEX plate_plans_key ON plate_plans(org_id,queue_id,source_id,plate_index);
ALTER TABLE plate_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plate_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON plate_plans
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE plate_presets (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  setup jsonb NOT NULL,
  PRIMARY KEY (org_id, name)
);
ALTER TABLE plate_presets ENABLE ROW LEVEL SECURITY;
ALTER TABLE plate_presets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON plate_presets
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

-- A maker can identify the exact plate used when confirming an observed job.
ALTER TABLE printer_jobs ADD COLUMN confirmed_plan jsonb;
