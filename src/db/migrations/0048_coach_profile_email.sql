-- 0048: denormalize coach email onto coach_profiles
-- Apply to: compound-sessions
--
-- auth.users lives in Supabase, not D1, so any code path needing a coach's
-- email today round-trips through the Supabase admin API. The activation-
-- reminder cron does N+1 of those per run (one per coach with no active
-- subscription); the bulk-outreach + nudge paths do the same. Stash the
-- email on the row at signup time so D1 alone can answer the lookup.
--
-- Backfilling existing rows is a one-time script run from the admin tool;
-- the column stays nullable so the migration itself never blocks.

ALTER TABLE coach_profiles ADD COLUMN email TEXT;
