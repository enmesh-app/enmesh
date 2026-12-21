-- The instance owns the relay address and credential. A workspace can opt
-- into one event type at a time and turn it off by deleting the row.
CREATE TABLE workshop_webhooks (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('bed-cooled', 'low-stock')),
  user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seq bigint NOT NULL DEFAULT 0,
  delivery text CHECK (delivery IN ('attempted', 'sent', 'failed')),
  attempted_at timestamptz,
  PRIMARY KEY (org_id, kind),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);
ALTER TABLE workshop_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_webhooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_webhooks USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
