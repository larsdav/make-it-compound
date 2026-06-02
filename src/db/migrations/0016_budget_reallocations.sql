-- Migration 0016 — budget reallocations ledger ("cover from another category").
-- Apply to: compound-core
--
-- When a category overspends for the month, the user can pull funds from
-- another category to cover it. The existing `budgets` table already
-- tracks per-category month amounts via `amount_cents`; reallocations
-- mutate two rows (from -= X, to += X) atomically. This table records
-- WHO moved WHAT WHEN so the budget editor can show a small "covered by"
-- history and so household members can see why a number changed.
--
-- Household-shared on the same model as budgets / goals / recurring
-- overrides (migration 0010 + 0011): household_id when present,
-- user_id alone for solo users.

CREATE TABLE IF NOT EXISTS budget_reallocations (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id      TEXT,
  month             TEXT NOT NULL, -- YYYY-MM-01
  from_category_id  TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  to_category_id    TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  note              TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Reads: "show every reallocation that affected (scope, month, category)".
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_scope_month
  ON budget_reallocations(COALESCE(household_id, user_id), month);

CREATE INDEX IF NOT EXISTS idx_budget_reallocations_to_category
  ON budget_reallocations(to_category_id, month);

CREATE INDEX IF NOT EXISTS idx_budget_reallocations_from_category
  ON budget_reallocations(from_category_id, month);
