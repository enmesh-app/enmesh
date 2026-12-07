ALTER TABLE file_entries ADD COLUMN trash_state text
  CHECK (trash_state IN ('trashing', 'trashed', 'restoring'));

CREATE VIEW visible_file_entries WITH (security_invoker = true) AS
SELECT f.* FROM file_entries f
WHERE NOT f.is_hidden AND NOT EXISTS (
  SELECT 1 FROM file_entries parent
  WHERE parent.id = f.parent_archive_id AND parent.org_id = f.org_id AND parent.is_hidden
);
