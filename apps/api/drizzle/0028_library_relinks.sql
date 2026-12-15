-- Keep the destination scan and its metadata for undo. Only one row owns a live path.
ALTER TABLE file_entries ADD COLUMN relink_shadow boolean NOT NULL DEFAULT false;
DROP INDEX file_entries_unique_path_uidx;
CREATE UNIQUE INDEX file_entries_unique_path_uidx
  ON file_entries(org_id, storage_source_id, relative_path, COALESCE(inner_path, ''))
  WHERE NOT relink_shadow;

CREATE OR REPLACE VIEW visible_file_entries WITH (security_invoker = true) AS
SELECT f.* FROM file_entries f
WHERE NOT f.is_hidden AND NOT f.nas_missing AND NOT f.relink_shadow AND NOT EXISTS (
  SELECT 1 FROM file_entries parent
  WHERE parent.id = f.parent_archive_id AND parent.org_id = f.org_id AND parent.is_hidden
);

CREATE TABLE library_relinks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  original_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  target_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  original_library uuid NOT NULL REFERENCES storage_sources(id),
  original_path text NOT NULL,
  original_mtime bigint,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, target_id)
);
CREATE INDEX library_relinks_original_idx ON library_relinks(org_id, original_id);
ALTER TABLE library_relinks ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_relinks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_relinks
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
