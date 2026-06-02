-- Migration 0025 — profiles.getting_started_dismissed for the dashboard
-- "Get the most out of Compound" checklist.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0025_profile_getting_started.sql
--      npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0025_profile_getting_started.sql
--
-- The checklist auto-hides once every step is done, but a power user with
-- intentionally incomplete state (e.g. no goals yet on purpose) should be
-- able to dismiss it permanently. localStorage was rejected because the
-- card would re-appear on every new device — a 5-item checklist showing
-- up for an established user is noise. One bit per profile is cheap.

ALTER TABLE profiles ADD COLUMN getting_started_dismissed INTEGER NOT NULL DEFAULT 0;
