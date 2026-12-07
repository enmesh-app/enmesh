ALTER TABLE file_entries ADD COLUMN creator_id uuid REFERENCES creators(id) ON DELETE SET NULL;
CREATE INDEX file_entries_org_creator_idx ON file_entries (org_id, creator_id);
