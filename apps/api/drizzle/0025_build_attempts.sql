CREATE TABLE build_attempts (
  org_id uuid NOT NULL,
  model_set_id uuid NOT NULL,
  build_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  queue_id uuid NOT NULL,
  number integer NOT NULL DEFAULT 1,
  file_id uuid NOT NULL,
  plate text NOT NULL,
  copies integer NOT NULL CHECK (copies BETWEEN 1 AND 10000),
  outputs jsonb NOT NULL,
  usable jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL CHECK (status IN ('queued','printing','done','failed','partial','unknown','cancelled')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, queue_id, number),
  FOREIGN KEY (org_id, model_set_id, build_id) REFERENCES named_builds(org_id, model_set_id, id) ON DELETE CASCADE
);
CREATE INDEX build_attempts_project ON build_attempts(org_id, model_set_id, build_id);
ALTER TABLE build_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE build_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON build_attempts
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

-- Keep the outcome even if the queue card disappears. A requeue starts a separate attempt.
CREATE FUNCTION track_build_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_attempt build_attempts%ROWTYPE;
BEGIN
  SELECT * INTO last_attempt FROM build_attempts
  WHERE org_id = OLD.org_id AND queue_id = OLD.id ORDER BY number DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' OR (NEW.status = 'queued' AND OLD.status <> 'queued') THEN
    UPDATE build_attempts SET status = CASE WHEN status = 'printing' THEN 'unknown' ELSE 'cancelled' END,
      updated_at = clock_timestamp()
      WHERE org_id = OLD.org_id AND id = last_attempt.id AND status IN ('printing', 'queued');
    IF TG_OP = 'UPDATE' THEN
      INSERT INTO build_attempts(org_id, model_set_id, build_id, queue_id, number, file_id, plate, copies, outputs, status)
      VALUES (OLD.org_id, last_attempt.model_set_id, last_attempt.build_id, OLD.id, last_attempt.number + 1,
        last_attempt.file_id, last_attempt.plate, NEW.quantity, last_attempt.outputs, 'queued');
    END IF;
  ELSIF OLD.status IS DISTINCT FROM NEW.status OR OLD.quantity IS DISTINCT FROM NEW.quantity THEN
    UPDATE build_attempts SET status = NEW.status, copies = NEW.quantity, updated_at = clock_timestamp()
      WHERE org_id = OLD.org_id AND id = last_attempt.id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER track_build_attempt AFTER UPDATE OF status, quantity OR DELETE ON print_queue_items
  FOR EACH ROW EXECUTE FUNCTION track_build_attempt();
