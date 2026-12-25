-- =============================================================================
-- V2.11.8 - Channel identities fit the columns that store them
-- Versioned migration, applied by infrastructure/scripts/migrate.js.
--
-- Four columns sized varchar(20) for a phone number also hold an additive
-- channel's identity, and "discord:<snowflake>" is 26-27 characters, so every
-- Discord lesson plan failed on insert. They become varchar(255), the size of
-- user_channels.channel_user_id. Widening keeps every row; safe to run again.
--
-- ROLLBACK: ALTER COLUMN ... TYPE VARCHAR(20) on each, once no row is longer.
-- =============================================================================

DO $$
BEGIN
  ALTER TABLE IF EXISTS chat_starts ALTER COLUMN phone_number TYPE VARCHAR(255);
  ALTER TABLE IF EXISTS lesson_plan_requests ALTER COLUMN phone_number TYPE VARCHAR(255);
  ALTER TABLE IF EXISTS video_quiz_deliveries ALTER COLUMN phone TYPE VARCHAR(255);
  ALTER TABLE IF EXISTS failed_operations ALTER COLUMN user_id TYPE VARCHAR(255);

  INSERT INTO schema_versions (version, description)
  VALUES ('2.11.8', 'Channel identities: widen chat_starts, lesson_plan_requests, video_quiz_deliveries, failed_operations identity columns to varchar(255)')
  ON CONFLICT (version) DO NOTHING;
END $$;

NOTIFY pgrst, 'reload schema';
