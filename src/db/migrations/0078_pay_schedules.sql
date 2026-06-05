-- Migration 0078 — pay_schedules: per-user paycheck cadence (Spec 3, Tier A).
-- Apply to: compound-core
--
-- Lets a user describe how they get paid (weekly / biweekly / semi-monthly /
-- monthly + an anchor pay date + optional expected per-check amount) so the
-- budget page can show a "this paycheck" overlay on top of the monthly
-- envelopes. Intentionally PERSONAL (UNIQUE user_id), not household-shared:
-- two earners in one household have different pay cadences, while the budget
-- envelopes they fund stay shared.
--
-- The monthly budget model is unchanged — this is an overlay, so there is no
-- change to the budgets table or any month-keyed aggregate.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0078_pay_schedules.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0078_pay_schedules.sql

CREATE TABLE IF NOT EXISTS pay_schedules (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  frequency    TEXT NOT NULL
                 CHECK (frequency IN ('weekly','biweekly','semimonthly','monthly')),
  -- Anchor pay date (YYYY-MM-DD): a real recent payday. weekly/biweekly project
  -- forward/back in 7/14-day steps from here; semimonthly/monthly ignore it
  -- except for the day-of-month.
  anchor_date  TEXT NOT NULL,
  -- Optional expected take-home per paycheck (cents). NULL = unknown; the UI
  -- then falls back to the month's expected income split across periods.
  amount_cents INTEGER,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
