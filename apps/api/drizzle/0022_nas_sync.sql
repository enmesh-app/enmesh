-- A Hub NAS source is a catalog. It never points at a server directory.
ALTER TABLE storage_sources ADD COLUMN nas_run_id uuid;
CREATE UNIQUE INDEX nas_sync_library_name ON storage_sources(org_id, name)
  WHERE kind = 'local_ro' AND config_json @> '{"nasSync":true}';

-- Track absence separately from manual hiding. An interrupted scan never hides files.
ALTER TABLE file_entries ADD COLUMN nas_seen_in uuid;
ALTER TABLE file_entries ADD COLUMN nas_missing boolean NOT NULL DEFAULT false;

CREATE OR REPLACE VIEW visible_file_entries WITH (security_invoker = true) AS
SELECT f.* FROM file_entries f
WHERE NOT f.is_hidden AND NOT f.nas_missing AND NOT EXISTS (
  SELECT 1 FROM file_entries parent
  WHERE parent.id = f.parent_archive_id AND parent.org_id = f.org_id AND parent.is_hidden
);

-- Only physical libraries protect a Hub filesystem path.
CREATE OR REPLACE FUNCTION enmesh_read_only_roots(fallback_root text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET app.current_org_id = ''
AS $$
  SELECT coalesce(array_agg(coalesce(config_json->>'rootPath', fallback_root)), ARRAY[]::text[])
  FROM public.storage_sources
  WHERE kind = 'local_ro' AND NOT (config_json @> '{"nasSync":true}')
$$;
