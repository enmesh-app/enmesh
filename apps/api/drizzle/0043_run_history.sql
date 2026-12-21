-- Build attempts retain their identity. A standalone queue card needs a new
-- identity on each start so a retry never overwrites the preceding print.
ALTER TABLE build_attempts ADD COLUMN run_snapshot jsonb;
ALTER TABLE build_attempts ADD COLUMN run_started_at timestamptz;
ALTER TABLE build_attempts ADD COLUMN run_ended_at timestamptz;
ALTER TABLE print_runs ADD COLUMN run_snapshot jsonb;
ALTER TABLE printer_jobs ADD COLUMN file_snapshot jsonb;
ALTER TABLE printer_jobs ADD COLUMN attempt_id uuid;
ALTER TABLE printer_jobs ADD COLUMN queue_run_id uuid;
CREATE UNIQUE INDEX printer_jobs_attempt ON printer_jobs(org_id, attempt_id) WHERE attempt_id IS NOT NULL;
CREATE UNIQUE INDEX printer_jobs_queue_run ON printer_jobs(org_id, queue_run_id) WHERE queue_run_id IS NOT NULL;

CREATE TABLE queue_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  outcome text CHECK (outcome IN ('done', 'failed', 'cancelled', 'unknown')),
  snapshot jsonb NOT NULL
);
-- A controller review outlives a deleted build. Release its annotation key
-- when the linked row goes away, without clearing its workspace.
ALTER TABLE printer_jobs ADD FOREIGN KEY (org_id, attempt_id)
  REFERENCES build_attempts(org_id, id) ON DELETE SET NULL (attempt_id);
ALTER TABLE queue_runs ADD UNIQUE (org_id, id);
ALTER TABLE printer_jobs ADD FOREIGN KEY (org_id, queue_run_id)
  REFERENCES queue_runs(org_id, id) ON DELETE SET NULL (queue_run_id);
CREATE INDEX queue_runs_by_queue ON queue_runs (org_id, queue_id, started_at DESC);
ALTER TABLE queue_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE queue_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON queue_runs USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

-- Only one matching plate can supply settings. Never infer a machine from
-- its display name or carry a recipe over to a different file revision.
CREATE FUNCTION print_snapshot(item print_queue_items, file_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  machine workspace_printers%ROWTYPE;
  file_fact file_entries%ROWTYPE;
  plate jsonb;
BEGIN
  SELECT * INTO file_fact FROM file_entries f WHERE f.org_id = item.org_id AND f.id = file_id;
  SELECT CASE WHEN count(*) = 1 THEN min(p.plan::text)::jsonb END INTO plate
    FROM plate_plans p WHERE p.org_id = item.org_id AND p.queue_id = item.id
      AND (file_id IS NULL OR p.source_id = file_id)
      AND (item.dispatch_printer_id IS NULL OR p.plan->>'printerId' = item.dispatch_printer_id::text);
  IF file_id IS NULL AND plate IS NOT NULL THEN
    SELECT * INTO file_fact FROM file_entries f WHERE f.org_id = item.org_id AND f.id = (plate->>'sourceId')::uuid;
  END IF;
  IF plate->>'sourceSha256' IS DISTINCT FROM file_fact.sha256 THEN plate = NULL; END IF;
  SELECT * INTO machine FROM workspace_printers p WHERE p.org_id = item.org_id
    AND p.id = coalesce(item.dispatch_printer_id, (plate->>'printerId')::uuid);
  RETURN jsonb_build_object('filename', file_fact.filename, 'revision', file_fact.sha256,
    'printerId', machine.id, 'printerName', machine.name, 'notes', item.notes, 'copies', item.quantity,
    'setup', CASE WHEN machine.id IS NULL THEN NULL ELSE machine.workshop END, 'plan', plate);
END $$;

-- This trigger follows track_build_attempt, which changes the attempt status.
CREATE FUNCTION track_run_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  attempt build_attempts%ROWTYPE;
BEGIN
  SELECT * INTO attempt FROM build_attempts WHERE org_id = OLD.org_id AND queue_id = OLD.id
    ORDER BY number DESC LIMIT 1;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'printing' AND NEW.status = 'printing' THEN
    IF attempt.id IS NOT NULL THEN
      UPDATE build_attempts SET run_snapshot = print_snapshot(NEW, attempt.file_id), run_started_at = clock_timestamp()
        WHERE org_id = OLD.org_id AND id = attempt.id;
    ELSE
      INSERT INTO queue_runs(org_id, queue_id, snapshot)
        VALUES (OLD.org_id, OLD.id, print_snapshot(NEW, NEW.file_entry_id));
    END IF;
  ELSIF OLD.status = 'printing' AND (TG_OP = 'DELETE' OR NEW.status <> 'printing') THEN
    -- A requeue can already have inserted the next attempt by this point.
    UPDATE build_attempts SET run_ended_at = clock_timestamp()
      WHERE org_id = OLD.org_id AND queue_id = OLD.id AND run_started_at IS NOT NULL AND run_ended_at IS NULL;
    UPDATE queue_runs SET ended_at = clock_timestamp(),
      outcome = CASE WHEN TG_OP = 'DELETE' THEN 'unknown'
        WHEN NEW.status IN ('done','failed','cancelled') THEN NEW.status ELSE 'unknown' END
      WHERE org_id = OLD.org_id AND queue_id = OLD.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER track_run_history_after
  AFTER UPDATE OF status OR DELETE ON print_queue_items
  FOR EACH ROW EXECUTE FUNCTION track_run_history();

CREATE FUNCTION snapshot_printer_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT jsonb_build_object('filename', NEW.filename, 'printerName', p.name) INTO NEW.file_snapshot
      FROM workspace_printers p WHERE p.org_id = NEW.org_id AND p.id = NEW.printer_id;
  ELSIF OLD.reviewed_at IS NULL AND NEW.reviewed_at IS NOT NULL AND NEW.queue_id IS NOT NULL THEN
    -- Review has just finished this queue row and holds its lock.
    SELECT a.id INTO NEW.attempt_id FROM build_attempts a
      WHERE a.org_id = NEW.org_id AND a.queue_id = NEW.queue_id
      ORDER BY a.number DESC LIMIT 1;
    IF NEW.attempt_id IS NULL THEN
      SELECT r.id INTO NEW.queue_run_id FROM queue_runs r
        WHERE r.org_id = NEW.org_id AND r.queue_id = NEW.queue_id AND r.outcome = NEW.outcome
        ORDER BY r.started_at DESC LIMIT 1;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER snapshot_printer_job_before
  BEFORE INSERT OR UPDATE OF reviewed_at ON printer_jobs
  FOR EACH ROW EXECUTE FUNCTION snapshot_printer_job();

CREATE FUNCTION snapshot_manual_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT jsonb_build_object('filename', f.filename, 'revision', f.sha256,
    'material', s.material)
    INTO NEW.run_snapshot
    FROM (SELECT 1) origin
    LEFT JOIN file_entries f ON f.org_id = NEW.org_id AND f.id = NEW.file_entry_id
    LEFT JOIN filaments s ON s.org_id = NEW.org_id AND s.id = NEW.filament_id;
  RETURN NEW;
END $$;
CREATE TRIGGER snapshot_manual_run_before
  BEFORE INSERT ON print_runs FOR EACH ROW EXECUTE FUNCTION snapshot_manual_run();
