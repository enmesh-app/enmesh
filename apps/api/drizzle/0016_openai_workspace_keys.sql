ALTER TABLE workspace_provider_keys
  DROP CONSTRAINT workspace_provider_keys_provider_check,
  ADD CONSTRAINT workspace_provider_keys_provider_check
    CHECK (provider IN ('anthropic', 'gemini', 'openai', 'openrouter'));
