-- Each retry starts with unknown consumption. Keep the original spool names and prices
-- on the attempt even if a later inventory sync changes or removes the spool.
ALTER TABLE build_attempts ADD COLUMN IF NOT EXISTS materials jsonb;
