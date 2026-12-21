CREATE TABLE alert_delivery_preferences (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channels jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (org_id, user_id)
);
ALTER TABLE alert_delivery_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_delivery_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_delivery_preferences USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE alert_push_subscriptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  subscription jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,id),
  UNIQUE (org_id,user_id,endpoint)
);
ALTER TABLE alert_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_push_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_push_subscriptions USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE alert_delivery_outbox (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('push','email','message','webhook')),
  title text NOT NULL,
  body text NOT NULL,
  due_at timestamptz NOT NULL,
  attempted_at timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','attempted','failed','suppressed')),
  PRIMARY KEY (org_id,id),
  UNIQUE (org_id,incident_id,user_id,channel),
  FOREIGN KEY (org_id,incident_id) REFERENCES printer_incidents(org_id,id) ON DELETE CASCADE
);
CREATE INDEX alert_delivery_due ON alert_delivery_outbox(org_id,due_at) WHERE state='pending';
ALTER TABLE alert_delivery_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_delivery_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_delivery_outbox USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
