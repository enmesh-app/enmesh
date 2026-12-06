-- Enmesh Row-Level Security (RLS) & PostgreSQL LISTEN/NOTIFY Triggers
-- Enforces strict multi-tenant organization_id isolation whenever app.current_org_id is set.

CREATE OR REPLACE FUNCTION enmesh_current_org_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_org_id', true), '')::uuid;
$$ LANGUAGE SQL STABLE;

DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'storage_sources',
    'file_entries',
    'geometry_fingerprints',
    'duplicate_groups',
    'creators',
    'model_sets',
    'tags',
    'collections',
    'ai_enrichments',
    'filaments',
    'print_queue_items',
    'print_runs',
    'integration_connections',
    'api_keys',
    'jobs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id()) WITH CHECK (enmesh_current_org_id() IS NULL OR org_id = enmesh_current_org_id())',
      tbl
    );
  END LOOP;
END $$;

-- Wake Rust geometry workers immediately via LISTEN/NOTIFY when jobs are enqueued
CREATE OR REPLACE FUNCTION enmesh_notify_job_insert() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify(
    'enmesh_jobs',
    json_build_object(
      'id', NEW.id,
      'org_id', NEW.org_id,
      'job_type', NEW.job_type,
      'lane', NEW.lane
    )::text
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enmesh_notify_job_insert ON jobs;
CREATE TRIGGER trg_enmesh_notify_job_insert
  AFTER INSERT ON jobs
  FOR EACH ROW
  WHEN (NEW.status = 'queued')
  EXECUTE FUNCTION enmesh_notify_job_insert();
