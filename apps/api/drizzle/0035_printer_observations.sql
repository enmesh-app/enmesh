CREATE TABLE printer_observations (
  printer_id uuid PRIMARY KEY REFERENCES workspace_printers(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status jsonb,
  polled_at timestamptz,
  last_good jsonb,
  last_good_at timestamptz,
  active_job_id uuid,
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  lease uuid
);
CREATE INDEX printer_observations_due_idx ON printer_observations (org_id, next_poll_at);
ALTER TABLE printer_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_observations
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE printer_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL REFERENCES workspace_printers(id) ON DELETE CASCADE,
  device_key text NOT NULL,
  observed_live boolean NOT NULL DEFAULT true,
  filename text,
  state text NOT NULL CHECK (state IN ('printing', 'paused', 'complete', 'cancelled', 'error', 'uncertain')),
  started_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  ended_at timestamptz,
  setup jsonb NOT NULL DEFAULT '{}'::jsonb,
  queue_id uuid,
  reviewed_at timestamptz,
  outcome text CHECK (outcome IN ('done', 'failed', 'ignored'))
);
CREATE UNIQUE INDEX printer_jobs_identity_idx ON printer_jobs (org_id, printer_id, device_key);
CREATE INDEX printer_jobs_recent_idx ON printer_jobs (org_id, printer_id, started_at DESC);
ALTER TABLE printer_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_jobs
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
