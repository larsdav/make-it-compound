-- Migration 0035 — planned one-off (or short-recurring) cashflow events.
-- Apply to: compound-core
--
-- The forecast page projects 12 weeks of bills + income from detected
-- recurring patterns. That misses two real cases users care about:
--   (a) One-shot known expenses: "$1,400 vet bill on Jun 12", a tax
--       payment, a wedding gift, a car repair the user already scheduled.
--   (b) One-shot known income: bonus, tax refund, side-gig payout the
--       user knows is landing on a given date.
--
-- These don't belong in recurring_overrides (different cadence semantics)
-- and they don't belong in transactions (they haven't happened yet —
-- adding them would corrupt category history). A dedicated table keeps
-- the model clean and lets the forecast UI render + edit them inline.
--
-- Household-aware: household_id is set on insert if the caller belongs
-- to one, so a partner's planned events show up in the shared forecast.
-- Solo users get NULL and the forecast falls back to user_id matching.
--
-- `kind` distinguishes outflow ('expense') from inflow ('income') so the
-- UI can color/sign them correctly without inferring from amount sign.
--
-- `recurrence` is intentionally tiny — most planned events are one-shot.
-- 'monthly' covers the rare "I want to add a $50 weekly allowance" case
-- without growing into a second recurring system. occurs_on is the next
-- (or only) date; the forecast loops it forward when recurrence != 'none'
-- using a fixed monthly step. Past occurrences are not stored; the table
-- describes intent, not history.

CREATE TABLE IF NOT EXISTS planned_cashflow_events (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id  TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('expense','income')),
  label         TEXT NOT NULL,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  occurs_on     TEXT NOT NULL,                          -- YYYY-MM-DD
  recurrence    TEXT NOT NULL DEFAULT 'none'
                  CHECK (recurrence IN ('none','monthly')),
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Hot read path: "all planned events for this household (or user) inside
-- the forecast window, ordered by date."
CREATE INDEX IF NOT EXISTS idx_planned_events_user_date
  ON planned_cashflow_events(user_id, occurs_on);
CREATE INDEX IF NOT EXISTS idx_planned_events_household_date
  ON planned_cashflow_events(household_id, occurs_on)
  WHERE household_id IS NOT NULL;
