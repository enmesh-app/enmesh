-- Resolve physical storage overlap without granting access to workspace records.
CREATE FUNCTION enmesh_read_only_roots(fallback_root text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET app.current_org_id = ''
AS $$
  SELECT coalesce(array_agg(coalesce(config_json->>'rootPath', fallback_root)), ARRAY[]::text[])
  FROM public.storage_sources
  WHERE kind = 'local_ro'
$$;

-- Serialize a read-only registration with a local trash or restore operation.
CREATE FUNCTION enmesh_lock_read_only_registration() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.kind = 'local_ro' THEN
    PERFORM pg_advisory_xact_lock(hashtext('enmesh_read_only_storage'));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enmesh_lock_read_only_registration
BEFORE INSERT OR UPDATE OF kind, config_json ON storage_sources
FOR EACH ROW EXECUTE FUNCTION enmesh_lock_read_only_registration();
