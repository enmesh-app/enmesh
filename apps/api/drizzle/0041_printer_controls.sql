-- The printer ID belongs to the physical machine. A replacement controller
-- gets fresh credentials, permissions and a new connection version.
ALTER TABLE workspace_printers
  DROP CONSTRAINT workspace_printers_kind_check,
  ADD CONSTRAINT workspace_printers_kind_check CHECK (kind IN ('moonraker','prusalink','bambu','octoprint','spoolman','filaman')),
  ADD COLUMN disconnected boolean NOT NULL DEFAULT false,
  ADD COLUMN connection_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN control_grants jsonb NOT NULL DEFAULT '{"owner":[],"admin":[]}'::jsonb,
  ADD COLUMN inspection jsonb;
DROP INDEX workspace_printers_origin;
CREATE UNIQUE INDEX workspace_printers_origin ON workspace_printers(org_id, origin) WHERE NOT disconnected;

CREATE TABLE printer_actions (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL,
  connection_version uuid NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('upload','start','pause','resume','cancel')),
  filename text,
  job_id text,
  queue_id uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','acknowledged','rejected','unknown')),
  checked_at timestamptz,
  checked_by text,
  FOREIGN KEY (org_id,printer_id) REFERENCES workspace_printers(org_id,id) ON DELETE CASCADE
);
CREATE INDEX printer_action_history ON printer_actions(org_id,printer_id,requested_at DESC);
CREATE UNIQUE INDEX one_unresolved_action ON printer_actions(org_id,printer_id)
  WHERE checked_at IS NULL AND outcome IN ('pending','unknown');
ALTER TABLE printer_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_actions
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
