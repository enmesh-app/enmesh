CREATE TABLE workshop_rule_settings (
  org_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  enabled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE workshop_rule_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_rule_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_rule_settings USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE workshop_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bed-cooled','low-stock')),
  group_name text,
  threshold numeric NOT NULL CHECK (threshold > 0),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workshop_rules_org ON workshop_rules(org_id);
ALTER TABLE workshop_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_rules USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE workshop_rule_samples (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES workshop_rules(id) ON DELETE CASCADE,
  target_id uuid NOT NULL,
  value numeric NOT NULL,
  source_key text NOT NULL,
  sample_at timestamptz NOT NULL,
  PRIMARY KEY(org_id,rule_id,target_id)
);
ALTER TABLE workshop_rule_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_rule_samples FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_rule_samples USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE workshop_rule_results (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  rule_id uuid REFERENCES workshop_rules(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('bed-cooled','low-stock')),
  target_id uuid NOT NULL,
  target_name text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  sample_at timestamptz NOT NULL,
  source_key text NOT NULL,
  UNIQUE(org_id,rule_id,target_id,source_key)
);
CREATE INDEX workshop_rule_results_org ON workshop_rule_results(org_id,seq DESC);
ALTER TABLE workshop_rule_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_rule_results FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_rule_results USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
