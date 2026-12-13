ALTER TABLE workspace_printers
  DROP CONSTRAINT workspace_printers_kind_check,
  ADD CONSTRAINT workspace_printers_kind_check CHECK (kind IN ('moonraker', 'prusalink', 'bambu', 'spoolman')),
  ADD COLUMN username text,
  ADD COLUMN serial text,
  ADD COLUMN sync_revision integer NOT NULL DEFAULT 0;

-- A remote spool keeps its local ID across refreshes and reconnects.
ALTER TABLE filaments
  ADD COLUMN spoolman_source text,
  ADD COLUMN spoolman_id integer,
  ADD COLUMN spoolman_missing boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX filaments_spoolman_key ON filaments (org_id, spoolman_source, spoolman_id);
