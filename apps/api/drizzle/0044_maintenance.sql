ALTER TABLE workspace_printers ADD COLUMN service_paused boolean NOT NULL DEFAULT false;

CREATE TABLE printer_service_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL REFERENCES workspace_printers(id) ON DELETE CASCADE,
  name text NOT NULL,
  interval_days integer,
  print_hours numeric,
  material_grams numeric,
  warning_kind text,
  checklist jsonb NOT NULL DEFAULT '[]',
  parts jsonb NOT NULL DEFAULT '[]',
  consumables jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (interval_days IS NOT NULL OR print_hours IS NOT NULL OR material_grams IS NOT NULL OR warning_kind IS NOT NULL),
  CHECK (interval_days IS NULL OR interval_days > 0),
  CHECK (print_hours IS NULL OR print_hours > 0),
  CHECK (material_grams IS NULL OR material_grams > 0),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, printer_id) REFERENCES workspace_printers(org_id, id)
);
CREATE INDEX printer_service_schedule_org ON printer_service_schedules(org_id, printer_id);
ALTER TABLE printer_service_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_service_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_service_schedules
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());

CREATE TABLE printer_service_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  printer_id uuid NOT NULL REFERENCES workspace_printers(id) ON DELETE CASCADE,
  schedule_id uuid,
  kind text NOT NULL CHECK (kind IN ('service','modification','firmware','nozzle','tuning','calibration','note')),
  at timestamptz NOT NULL DEFAULT now(),
  notes text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, printer_id) REFERENCES workspace_printers(org_id, id),
  FOREIGN KEY (org_id, schedule_id) REFERENCES printer_service_schedules(org_id, id)
);
CREATE INDEX printer_service_logs_recent ON printer_service_logs(org_id, printer_id, at DESC);
ALTER TABLE printer_service_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE printer_service_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON printer_service_logs
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
