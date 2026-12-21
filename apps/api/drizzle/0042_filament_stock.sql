-- Keep one stock record per physical spool. A new weighing establishes a
-- baseline for later corrections. A move does not change that baseline.
ALTER TABLE filaments
  ADD COLUMN stock_epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN stock_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN kind text NOT NULL DEFAULT 'spool' CHECK (kind IN ('spool','bulk')),
  ADD COLUMN storage text,
  ADD COLUMN tare_grams double precision,
  ADD COLUMN price_per_kg double precision,
  ADD COLUMN currency text,
  ADD COLUMN preset text,
  ADD COLUMN low_stock_grams double precision,
  ADD COLUMN shopping boolean NOT NULL DEFAULT false,
  ADD COLUMN dried jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN location jsonb,
  ADD COLUMN location_version uuid,
  ADD CHECK ((price_per_kg IS NULL) = (currency IS NULL)),
  ADD CHECK (location IS NULL OR (kind = 'spool' AND storage IS NULL));

CREATE UNIQUE INDEX filaments_slot ON filaments
  (org_id, (location->>'printerId'), lower(location->>'feeder'), (location->>'slot'))
  WHERE location IS NOT NULL;
