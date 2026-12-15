-- Keep one destination across retries, even if the first completion response was lost.
ALTER TABLE tus_uploads ADD COLUMN capture_batch_id uuid;
CREATE INDEX tus_uploads_capture_batch_idx ON tus_uploads(org_id, user_id, capture_batch_id)
  WHERE capture_batch_id IS NOT NULL;
