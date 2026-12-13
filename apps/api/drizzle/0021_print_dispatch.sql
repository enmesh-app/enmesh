-- The version changes on every edit or dispatch. A stale confirmation cannot start a job.
ALTER TABLE print_queue_items
  ADD COLUMN dispatch_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN dispatch_printer_id uuid,
  ADD COLUMN dispatch_printer_name text,
  ADD COLUMN dispatch_state text CHECK (dispatch_state IN ('sending', 'unknown', 'started')),
  ADD COLUMN dispatch_at timestamptz;

CREATE UNIQUE INDEX print_queue_dispatch_printer ON print_queue_items (org_id, dispatch_printer_id)
  WHERE dispatch_state IS NOT NULL;
