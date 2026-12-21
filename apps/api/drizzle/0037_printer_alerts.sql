CREATE TABLE printer_alert_settings (
  org_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  settings jsonb NOT NULL
);
ALTER TABLE printer_alert_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_alert_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_alert_settings
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE printer_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('paused','runout','error','offline','complete')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  muted_until timestamptz,
  UNIQUE (org_id, id)
);
CREATE INDEX printer_incidents_open ON printer_incidents (org_id, opened_at DESC) WHERE acknowledged_at IS NULL;
ALTER TABLE printer_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_incidents
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE printer_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL REFERENCES workspace_printers(id) ON DELETE CASCADE,
  job_id uuid REFERENCES printer_jobs(id) ON DELETE SET NULL,
  filename text,
  kind text NOT NULL CHECK (kind IN ('paused','runout','error','offline','complete','started','resumed','reconnected','unknown')),
  happened_at timestamptz NOT NULL,
  poll_order integer NOT NULL DEFAULT 0,
  incident_id uuid,
  event_key text NOT NULL,
  UNIQUE (org_id, printer_id, event_key),
  FOREIGN KEY (org_id, incident_id) REFERENCES printer_incidents(org_id, id)
);
CREATE INDEX printer_events_timeline ON printer_events (org_id, printer_id, happened_at DESC);
CREATE INDEX printer_events_incident ON printer_events (org_id, incident_id) WHERE incident_id IS NOT NULL;
ALTER TABLE printer_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_events
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
