-- Migration 0011 — user-controlled overrides for recurring detection.
-- Apply to: compound-core
--
-- The detector groups transactions by merchant_name (or name) and treats
-- anything seen in 3+ of the last 6 months as recurring. That heuristic
-- catches subscriptions well but mis-fires on regular non-subscription
-- spending (e.g. a frequent flier showing up on Delta three months in a
-- row, or three trips to the same coffee shop). It also misses subscriptions
-- whose merchant_name varies month-to-month or whose history is too short.
--
-- This table lets users manually correct both directions:
--   - `kind = 'exclude'`      → merchant is removed from the recurring list
--                               even if the heuristic flagged it.
--   - `kind = 'force_include'`→ merchant is added to the recurring list
--                               even if the heuristic didn't flag it (as
--                               long as it has at least one transaction).
--
-- Overrides are household-shared on the same model as goals/budgets:
-- if the user is in a household, household_id is set and every member
-- sees the override; for solo users household_id is NULL and the
-- override is scoped to that user alone.
--
-- Uniqueness: one override per (household_or_user, merchant_key). Flipping
-- between exclude and force_include is an UPSERT.

CREATE TABLE IF NOT EXISTS recurring_overrides (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  household_id TEXT,
  merchant_key TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('exclude', 'force_include')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One override per (scope, merchant). COALESCE picks household_id when set,
-- falling back to user_id for solo users — the same scope rule as the
-- household-shared resources from 0010.
CREATE UNIQUE INDEX IF NOT EXISTS recurring_overrides_scope_merchant_idx
  ON recurring_overrides (COALESCE(household_id, user_id), merchant_key);

CREATE INDEX IF NOT EXISTS recurring_overrides_user_idx
  ON recurring_overrides (user_id);
CREATE INDEX IF NOT EXISTS recurring_overrides_household_idx
  ON recurring_overrides (household_id);
