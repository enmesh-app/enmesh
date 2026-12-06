-- Distinguish license terms, rights holder/licensor, and workspace-level usage rights
-- Also adds Creator-level commercial merchant membership tracking.

ALTER TABLE file_entries
  ADD COLUMN IF NOT EXISTS usage_rights TEXT NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS rights_holder TEXT,
  ADD COLUMN IF NOT EXISTS license_grant_url TEXT,
  ADD COLUMN IF NOT EXISTS license_expires_at TIMESTAMPTZ;

UPDATE file_entries
SET usage_rights = CASE
  WHEN commercial_prints_allowed IS TRUE THEN 'licensed'
  WHEN commercial_prints_allowed IS FALSE THEN 'personal_only'
  ELSE 'unverified'
END
WHERE usage_rights = 'unverified' AND commercial_prints_allowed IS NOT NULL;

CREATE INDEX IF NOT EXISTS file_entries_usage_rights_idx ON file_entries(org_id, usage_rights);

ALTER TABLE model_sets
  ADD COLUMN IF NOT EXISTS usage_rights TEXT NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS rights_holder TEXT,
  ADD COLUMN IF NOT EXISTS license_grant_url TEXT,
  ADD COLUMN IF NOT EXISTS license_expires_at TIMESTAMPTZ;

UPDATE model_sets
SET usage_rights = CASE
  WHEN commercial_prints_allowed IS TRUE THEN 'licensed'
  WHEN commercial_prints_allowed IS FALSE THEN 'personal_only'
  ELSE 'unverified'
END
WHERE usage_rights = 'unverified' AND commercial_prints_allowed IS NOT NULL;

CREATE INDEX IF NOT EXISTS model_sets_usage_rights_idx ON model_sets(org_id, usage_rights);

ALTER TABLE creators
  ADD COLUMN IF NOT EXISTS commercial_membership_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS commercial_tier_name TEXT,
  ADD COLUMN IF NOT EXISTS commercial_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS commercial_terms_url TEXT;
