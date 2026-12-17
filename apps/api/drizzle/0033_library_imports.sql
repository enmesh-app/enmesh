-- Reuse one reversible snapshot per workspace file across all catalog formats.
ALTER TABLE printventory_records
  DROP CONSTRAINT printventory_records_format_check,
  ADD CONSTRAINT printventory_records_format_check
    CHECK (format IN ('backup', 'json', 'printstash', 'manyfold', 'csv'));
