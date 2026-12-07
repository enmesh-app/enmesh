CREATE TABLE print_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT print_batches_org_name_unique UNIQUE (org_id, name)
);

ALTER TABLE print_queue_items
  ADD COLUMN batch_id uuid REFERENCES print_batches(id) ON DELETE SET NULL,
  ADD COLUMN filament_id uuid REFERENCES filaments(id) ON DELETE SET NULL,
  ALTER COLUMN status SET DEFAULT 'queued';

INSERT INTO print_batches (org_id, name)
  SELECT DISTINCT org_id, batch_name FROM print_queue_items
  WHERE batch_name IS NOT NULL AND btrim(batch_name) <> '';

UPDATE print_queue_items AS item
  SET batch_id = batch.id
  FROM print_batches AS batch
  WHERE batch.org_id = item.org_id AND batch.name = item.batch_name;

UPDATE print_queue_items SET status = 'queued' WHERE status = 'todo';
ALTER TABLE print_queue_items DROP COLUMN batch_name;

ALTER TABLE print_runs ADD COLUMN filament_id uuid REFERENCES filaments(id) ON DELETE SET NULL;
CREATE INDEX print_runs_org_model_idx ON print_runs (org_id, model_set_id);
CREATE INDEX print_runs_org_file_idx ON print_runs (org_id, file_entry_id);
CREATE INDEX print_queue_items_batch_idx ON print_queue_items (batch_id);

CREATE TABLE plate_filaments (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_entry_id uuid NOT NULL REFERENCES file_entries(id) ON DELETE CASCADE,
  plate_index integer NOT NULL,
  slot_index integer NOT NULL,
  filament_id uuid NOT NULL REFERENCES filaments(id) ON DELETE CASCADE,
  PRIMARY KEY (org_id, file_entry_id, plate_index, slot_index),
  CHECK (plate_index >= 0 AND slot_index >= 0)
);
CREATE INDEX plate_filaments_filament_idx ON plate_filaments (filament_id);

ALTER TABLE print_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON print_batches
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());

ALTER TABLE plate_filaments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON plate_filaments
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
