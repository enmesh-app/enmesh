-- A bonus remains an independent Model Set. The optional relationship stays within its workspace.
ALTER TABLE model_sets ADD COLUMN patreon_post_date text;
ALTER TABLE model_sets ADD COLUMN linked_model_set_id uuid;
ALTER TABLE model_sets ADD CONSTRAINT model_sets_patreon_date_check
  CHECK (patreon_post_date IS NULL OR patreon_post_date ~ '^\d{4}-\d{2}-\d{2}$');
ALTER TABLE model_sets ADD CONSTRAINT model_sets_link_distinct_check
  CHECK (linked_model_set_id IS NULL OR linked_model_set_id <> id);
CREATE UNIQUE INDEX model_sets_org_id_id_uq ON model_sets(org_id, id);
ALTER TABLE model_sets ADD CONSTRAINT model_sets_linked_same_org_fk
  FOREIGN KEY (org_id, linked_model_set_id) REFERENCES model_sets(org_id, id) ON DELETE SET NULL (linked_model_set_id);
CREATE INDEX model_sets_linked_model_idx ON model_sets(org_id, linked_model_set_id)
  WHERE linked_model_set_id IS NOT NULL;
