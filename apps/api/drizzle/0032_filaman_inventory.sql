ALTER TABLE workspace_printers
  DROP CONSTRAINT workspace_printers_kind_check,
  ADD CONSTRAINT workspace_printers_kind_check CHECK (kind IN ('moonraker', 'prusalink', 'bambu', 'spoolman', 'filaman')),
  ADD COLUMN last_synced_at timestamptz;

-- Keep the source label when a connection goes away. Earlier remote rows are Spoolman.
ALTER TABLE filaments ADD COLUMN inventory_provider text
  CHECK (inventory_provider IN ('spoolman', 'filaman'));
