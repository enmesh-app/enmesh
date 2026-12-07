ALTER TABLE tus_uploads
  ADD COLUMN capture_model_set_id uuid REFERENCES model_sets(id) ON DELETE SET NULL;
