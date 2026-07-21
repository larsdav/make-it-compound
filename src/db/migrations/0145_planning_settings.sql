-- Migration 0145 — FIRE planning settings (Phase B: /app/plan).
-- Apply to: compound-core
--
-- Two additions (contract: specs/financial-planning.md §FIRE plan):
--
-- 1. profiles.birth_year — year only, deliberately not a full DOB (privacy-
--    light; year is enough for target-age math and 50+/55+ catch-up limits).
--    NOT part of the KV profile cache column set — writes need no
--    invalidateProfileCache call. NULL = unset (the plan page falls back to
--    the old years-to-65 framing).
--
-- 2. planning_settings — one row per household (goals shared-resource rule:
--    any member reads AND edits; reads via sharedResourceWhere, the row is
--    stamped with the creator's user_id + household_id). Holds the FIRE
--    target overrides and the contribution-waterfall config:
--      • fire_target_cents NULL = derived (annual spend × 25 via SWR) —
--        never write the derived value back (the income-overlay rule).
--      • expected_real_return_bps / swr_bps: basis points, defaults 500/400.
--      • waterfall_json: versioned JSON ({schemaVersion, steps:[...]}) — the
--        user-configured priority order, per-step enablement and manual YTD
--        entries. JSON per the method_data precedent: display/config shape,
--        nothing queries into it. The app NEVER prescribes the order; the
--        default template is a suggestion the user accepts/edits.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0145_planning_settings.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0145_planning_settings.sql

ALTER TABLE profiles ADD COLUMN birth_year INTEGER
  CHECK (birth_year IS NULL OR (birth_year >= 1900 AND birth_year <= 2100));

CREATE TABLE IF NOT EXISTS planning_settings (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id             TEXT,
  fire_target_cents        INTEGER CHECK (fire_target_cents IS NULL OR fire_target_cents > 0),
  target_age               INTEGER CHECK (target_age IS NULL OR (target_age >= 25 AND target_age <= 100)),
  expected_real_return_bps INTEGER NOT NULL DEFAULT 500
                             CHECK (expected_real_return_bps >= 0 AND expected_real_return_bps <= 1500),
  swr_bps                  INTEGER NOT NULL DEFAULT 400
                             CHECK (swr_bps >= 200 AND swr_bps <= 600),
  waterfall_json           TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One settings row per user (the household read resolves to whichever member
-- created it; a second member's write UPDATEs that row, never inserts a twin).
CREATE UNIQUE INDEX IF NOT EXISTS idx_planning_settings_user
  ON planning_settings(user_id);
CREATE INDEX IF NOT EXISTS idx_planning_settings_household
  ON planning_settings(household_id) WHERE household_id IS NOT NULL;
