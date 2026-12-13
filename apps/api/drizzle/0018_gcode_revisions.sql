CREATE TABLE gcode_revisions (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  model_set_id uuid NOT NULL REFERENCES model_sets(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  file_entry_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  source_file_entry_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, model_set_id, version)
);
CREATE UNIQUE INDEX gcode_revision_link ON gcode_revisions
  (org_id, model_set_id, file_entry_id, source_file_entry_id, sha256, source_sha256);

ALTER TABLE gcode_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON gcode_revisions
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

-- Older workers skipped these files or treated sliced plates as ordinary meshes.
INSERT INTO jobs (org_id, job_type, payload_json)
SELECT f.org_id, 'process_geometry', jsonb_build_object('fileEntryId', f.id)
FROM file_entries f
WHERE (f.format IN ('gcode','bgcode') OR lower(f.filename) LIKE '%.gcode.3mf')
  AND f.trash_state IS NULL AND f.size_bytes <= 134217728
  AND NOT EXISTS (SELECT FROM file_entries p WHERE p.id = f.parent_archive_id AND p.trash_state IS NOT NULL)
  AND NOT EXISTS (SELECT FROM jobs j WHERE j.org_id = f.org_id AND j.job_type = 'process_geometry'
    AND j.status IN ('queued', 'running') AND j.payload_json->>'fileEntryId' = f.id::text);
