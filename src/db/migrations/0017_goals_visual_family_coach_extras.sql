-- Migration 0017: backfill columns added to prod by hand before this file
--                   existed (goals visuals + family share, coach profile extras)
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0017_goals_visual_family_coach_extras.sql
--
-- Why this exists: between the initial Cloudflare migration and the
-- introduction of numbered migration files, four columns were added to
-- `goals` (emoji, color, is_family_visible, archived_at) and three to
-- `coach_profiles` (booking_url, avatar_r2_key, short_bio) directly on
-- prod via ad-hoc `wrangler d1 execute` runs. They were never written as
-- a migration file, so the dev D1 was missing all seven columns — which
-- surfaced as `D1_ERROR: no such column: emoji` on /app render after
-- next deploy:dev.
--
-- This file records those ALTERs so:
--   - dev (and any future fresh env) can replay them
--   - the migration ledger reflects what's actually live in prod
--
-- Safe to run on prod: each ALTER will fail with "duplicate column name"
-- if already present. Either run on dev only (the only env that needs
-- them) or wrap each statement in defensive scripting.

ALTER TABLE goals ADD COLUMN emoji TEXT;
ALTER TABLE goals ADD COLUMN color TEXT NOT NULL DEFAULT '#10B981';
ALTER TABLE goals ADD COLUMN is_family_visible INTEGER NOT NULL DEFAULT 0;
ALTER TABLE goals ADD COLUMN archived_at TEXT;

ALTER TABLE coach_profiles ADD COLUMN booking_url TEXT;
ALTER TABLE coach_profiles ADD COLUMN avatar_r2_key TEXT;
ALTER TABLE coach_profiles ADD COLUMN short_bio TEXT;
