ALTER TABLE ai_enrichments
  ALTER COLUMN embedding TYPE vector,
  ADD COLUMN IF NOT EXISTS search_source_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS ai_enrichments_search_file_idx
  ON ai_enrichments (org_id, provider, model, file_entry_id)
  WHERE search_source_hash IS NOT NULL;
