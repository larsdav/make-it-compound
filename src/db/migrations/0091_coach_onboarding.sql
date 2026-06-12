-- Migration 0091 — coach application methodology preference + post-approval
-- onboarding checklist (Gap 10).
-- Apply to: compound-core
--
-- 1. coach_profiles.preferred_budget_method — the applicant's answer to
--    "What budgeting method do you use with clients?" on /coaches/apply.
--    NULL = "Not sure yet" / unanswered (the question is optional). On
--    approval this seeds coach_settings.default_budget_method (fallback
--    'plan_ahead'; a 'custom' preference also falls back to 'plan_ahead'
--    because custom can't be a default before a template exists — the
--    onboarding checklist drives template creation instead).
-- 2. coach_profiles.preferred_allow_client_choice — the applicant's answer to
--    the client-choice question. NULL = unanswered (distinguished from an
--    explicit "same method for everyone" = 0 so the admin review UI can show
--    "not answered"). Seeds coach_settings.allow_client_choice (fallback 0).
-- 3. coach_onboarding_progress — one row per approved coach tracking the
--    post-approval first-run checklist on /coach. Steps flip to 1 as side
--    effects of the real actions (settings visit/save, first template save,
--    first client connection, first session note). completed_at set = the
--    checklist is done or dismissed and never shown again.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0091_coach_onboarding.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0091_coach_onboarding.sql

ALTER TABLE coach_profiles ADD COLUMN preferred_budget_method TEXT
  CHECK (preferred_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom'));
ALTER TABLE coach_profiles ADD COLUMN preferred_allow_client_choice INTEGER
  CHECK (preferred_allow_client_choice IN (0,1));

CREATE TABLE IF NOT EXISTS coach_onboarding_progress (
  id                            TEXT PRIMARY KEY,
  -- UNIQUE doubles as the lookup index — no separate index needed.
  coach_id                      TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  step_methodology_set          INTEGER NOT NULL DEFAULT 0,
  -- Only relevant when the coach's method is custom.
  step_custom_template_created  INTEGER NOT NULL DEFAULT 0,
  step_first_client_invited     INTEGER NOT NULL DEFAULT 0,
  step_first_session_note       INTEGER NOT NULL DEFAULT 0,
  -- Set on dismiss OR when every applicable step is done and acknowledged.
  -- Non-null = never show the checklist again.
  completed_at                  TEXT,
  created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
