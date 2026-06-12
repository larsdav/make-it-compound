-- Migration 0092 — subscription cancellation & reactivation flow (Gap 5).
-- Apply to: compound-core
--
-- Subscription cancellation ARCHIVES nothing and DELETES nothing: the user's
-- active budget_setup row gets cancelled_at stamped (distinct from
-- archived_at, which marks method changes) and every method-specific data
-- table (fixed_bills, sinking_funds, zero_based_categories,
-- fifty_thirty_twenty_categories, custom snapshots, mappings) stays intact.
-- A row is ACTIVE only when BOTH archived_at IS NULL AND cancelled_at IS
-- NULL — every active-setup query carries both filters.
--
-- Reactivation inside 12 months clears cancelled_at (pure un-cancel, no data
-- migration). Past 12 months the row is archived with the new
-- archived_reason 'expired' and the user starts fresh — which needs the
-- CHECK constraint extended, hence the table rebuild (SQLite can't alter a
-- CHECK in place; same pattern as migration 0088).
--
-- profiles gains the reactivation bookkeeping (last_active_method is the
-- method snapshot taken at cancellation so /app/reactivate can render
-- "your X setup is saved" without scanning budget_setup rows).
--
-- coach_connections gains inactive_at: a client's cancellation soft-pauses
-- the coaching connection (badge on the coach dashboard) instead of removing
-- it, so reactivation restores it by clearing the stamp.

PRAGMA defer_foreign_keys = true;

-- ── budget_setup rebuild: add cancelled_at + archived_reason 'expired' ──────

CREATE TABLE budget_setup_new (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  budget_method        TEXT NOT NULL
                         CHECK (budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom')),
  setup_version        INTEGER NOT NULL DEFAULT 1,
  monthly_income_cents INTEGER,
  method_data          TEXT NOT NULL DEFAULT '{}',
  completed_at         TEXT,
  -- Archive pattern (migration 0088): a method change stamps these instead
  -- of deleting the row. 'expired' (this migration) marks a cancelled setup
  -- that aged past the 12-month restore window at reactivation time.
  archived_at          TEXT,
  archived_reason      TEXT
                         CHECK (archived_reason IS NULL
                                OR archived_reason IN ('method_change','coach_reset','user_request','abandoned','expired')),
  -- Subscription cancellation stamp (this migration) — orthogonal to
  -- archived_at; both can be set (a user who changed method then cancelled).
  -- Active = archived_at IS NULL AND cancelled_at IS NULL.
  cancelled_at         TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO budget_setup_new
  (id, user_id, budget_method, setup_version, monthly_income_cents, method_data,
   completed_at, archived_at, archived_reason, created_at, updated_at)
SELECT
  id, user_id, budget_method, setup_version, monthly_income_cents, method_data,
  completed_at, archived_at, archived_reason, created_at, updated_at
FROM budget_setup;

DROP TABLE budget_setup;
ALTER TABLE budget_setup_new RENAME TO budget_setup;

CREATE INDEX IF NOT EXISTS idx_budget_setup_method ON budget_setup(budget_method);
-- One row per user occupying the "current" slot — cancelled rows keep the
-- slot (archived_at stays NULL) so no second setup can be created while
-- cancelled; reactivation either clears cancelled_at or archives as
-- 'expired', freeing the slot for a fresh start.
CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_setup_active_user
  ON budget_setup(user_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_budget_setup_user ON budget_setup(user_id);

-- ── profiles: reactivation bookkeeping ──────────────────────────────────────

ALTER TABLE profiles ADD COLUMN last_active_method TEXT;
ALTER TABLE profiles ADD COLUMN reactivated_at TEXT;
ALTER TABLE profiles ADD COLUMN reactivation_count INTEGER NOT NULL DEFAULT 0;

-- ── coach_connections: soft-pause on client cancellation ────────────────────

ALTER TABLE coach_connections ADD COLUMN inactive_at TEXT;
