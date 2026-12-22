ALTER TABLE workspace_printers ADD CONSTRAINT workspace_printers_org_id_id_key UNIQUE (org_id, id);

CREATE TABLE workshop_cameras (
  org_id uuid NOT NULL,
  printer_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  record boolean NOT NULL DEFAULT false,
  image_check boolean NOT NULL DEFAULT false,
  members_can_view boolean NOT NULL DEFAULT false,
  retention_hours integer NOT NULL DEFAULT 24 CHECK (retention_hours BETWEEN 1 AND 168),
  PRIMARY KEY (org_id, printer_id),
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, printer_id) REFERENCES workspace_printers(org_id, id) ON DELETE CASCADE
);
ALTER TABLE workshop_cameras ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_cameras FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_cameras
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE workshop_camera_frames (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  printer_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  job_id uuid REFERENCES printer_jobs(id) ON DELETE SET NULL,
  progress real,
  layer integer,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 1048576),
  FOREIGN KEY (org_id, printer_id) REFERENCES workshop_cameras(org_id, printer_id) ON DELETE CASCADE
);
CREATE INDEX workshop_camera_frames_recent ON workshop_camera_frames(org_id, printer_id, captured_at DESC);
ALTER TABLE workshop_camera_frames ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_camera_frames FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workshop_camera_frames
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
