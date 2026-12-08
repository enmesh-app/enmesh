ALTER TABLE ai_enrichments ADD COLUMN IF NOT EXISTS vision_source_sha256 text;

CREATE UNIQUE INDEX IF NOT EXISTS ai_enrichments_vision_file_idx
  ON ai_enrichments (org_id, file_entry_id, provider, model)
  WHERE vision_source_sha256 IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS jobs_active_vision_idx
  ON jobs (org_id, (payload_json->>'fileEntryId'), (payload_json->>'sha256'),
    (payload_json->>'provider'), (payload_json->>'model'))
  WHERE job_type = 'analyze_thumbnail' AND status IN ('queued', 'running');

CREATE OR REPLACE VIEW vision_caption_candidates WITH (security_invoker = true) AS
SELECT f.id, f.org_id, f.sha256, f.thumbnail_key, choice.provider, choice.model
FROM visible_file_entries f
JOIN workspace_settings w ON w.org_id = f.org_id
CROSS JOIN LATERAL (SELECT
  coalesce(w.settings_json->>'aiVisionProvider', 'ollama') AS provider,
  btrim(coalesce(w.settings_json->>'aiVisionModel', 'llava:13b')) AS model
) choice
WHERE w.settings_json @> '{"aiEnabled":true,"aiVisionEnabled":true}'
  AND choice.provider IN ('ollama', 'openai_compatible')
  AND char_length(choice.model) BETWEEN 1 AND 120
  AND f.trash_state IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM file_entries parent
    WHERE parent.id = f.parent_archive_id AND parent.org_id = f.org_id AND parent.trash_state IS NOT NULL
  )
  AND f.sha256 IS NOT NULL
  AND f.thumbnail_key IN (
    'thumbnails/' || f.org_id || '/' || f.id || '.png',
    'thumbnails/' || f.org_id || '/' || f.id || '.webp'
  )
  AND NOT EXISTS (
    SELECT 1 FROM ai_enrichments a
    WHERE a.org_id = f.org_id AND a.file_entry_id = f.id
      AND a.provider = choice.provider AND a.model = choice.model
      AND a.vision_source_sha256 = f.sha256
  );

CREATE OR REPLACE FUNCTION enqueue_vision_captions(workspace_id uuid, target_file uuid, batch_size int)
RETURNS int LANGUAGE sql AS $$
  WITH queued AS (
    INSERT INTO jobs (org_id, job_type, lane, payload_json, max_attempts)
    SELECT c.org_id, 'analyze_thumbnail', 'analysis',
      jsonb_build_object('fileEntryId', c.id, 'sha256', c.sha256, 'provider', c.provider, 'model', c.model), 2
    FROM vision_caption_candidates c
    WHERE c.org_id = workspace_id AND (target_file IS NULL OR c.id = target_file)
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.org_id = c.org_id AND j.job_type = 'analyze_thumbnail'
          AND j.status IN ('queued', 'running')
          AND j.payload_json->>'fileEntryId' = c.id::text
          AND j.payload_json->>'sha256' = c.sha256
          AND j.payload_json->>'provider' = c.provider
          AND j.payload_json->>'model' = c.model
      )
    ORDER BY c.id
    LIMIT least(greatest(batch_size, 0), 100)
    ON CONFLICT DO NOTHING
    RETURNING id
  )
  SELECT count(*)::int FROM queued
$$;
