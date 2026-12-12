-- Keep the source, request, and answers with the workspace-scoped enrichment.
ALTER TABLE ai_enrichments ADD COLUMN license_review jsonb;
