-- Notes use the canonical source row. A reviewed job linked to a build
-- always uses the attempt key. Photos have their own lifetime and revision.
CREATE TABLE run_notes (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_key text NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  note jsonb NOT NULL,
  PRIMARY KEY (org_id, run_key)
);
ALTER TABLE run_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON run_notes USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE run_photos (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_key text NOT NULL,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 5000000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_photos_source ON run_photos(org_id, run_key);
ALTER TABLE run_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON run_photos USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

CREATE FUNCTION clear_run_annotations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM run_photos WHERE org_id = OLD.org_id AND run_key = TG_ARGV[0] || OLD.id::text;
  DELETE FROM run_notes WHERE org_id = OLD.org_id AND run_key = TG_ARGV[0] || OLD.id::text;
  RETURN NULL;
END $$;
CREATE TRIGGER clear_attempt_annotations AFTER DELETE ON build_attempts
  FOR EACH ROW EXECUTE FUNCTION clear_run_annotations('attempt:');
CREATE TRIGGER clear_job_annotations AFTER DELETE ON printer_jobs
  FOR EACH ROW EXECUTE FUNCTION clear_run_annotations('job:');
CREATE TRIGGER clear_run_annotations AFTER DELETE ON print_runs
  FOR EACH ROW EXECUTE FUNCTION clear_run_annotations('run:');
CREATE TRIGGER clear_queue_annotations AFTER DELETE ON queue_runs
  FOR EACH ROW EXECUTE FUNCTION clear_run_annotations('queue:');
