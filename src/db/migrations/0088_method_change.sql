-- Migration 0088 — customer-initiated budget method change (Sprint 5).
-- Apply to: compound-core
--
-- Method changes ARCHIVE the old setup instead of deleting/overwriting it:
-- budget_setup gains archived_at + archived_reason, and the one-row-per-user
-- UNIQUE(user_id) becomes a PARTIAL unique index (one ACTIVE row per user —
-- archived_at IS NULL). Archived rows keep their method_data and stay joined
-- to their method's raw-data tables (fixed_bills, sinking_funds,
-- zero_based_categories, fifty_thirty_twenty_categories,
-- custom_method_client_setup, mappings), which is what makes "restore my
-- previous setup" a pure un-archive.
--
-- budget_method_history is APPEND-ONLY (support + analytics + the restore
-- offer); never update or delete its rows.
--
-- coach_connections gains the "method changed — review recommended" flag the
-- coach dashboard shows until the coach dismisses it.
--
-- NOTE on rollout flags: Sprint 5 removes the budget-method KV kill-switches
-- entirely (all four methods ship live). There is no feature_flags table —
-- the gates were KV keys. After deploying, delete the stale keys per env:
--   npx wrangler kv key delete flag:budget_methodology_zero_based          --binding KV_CACHE --remote [--env dev]
--   npx wrangler kv key delete flag:budget_methodology_fifty_thirty_twenty --binding KV_CACHE --remote [--env dev]
--   npx wrangler kv key delete flag:budget_methodology_custom              --binding KV_CACHE --remote [--env dev]
-- (Leaving them set is harmless — no code reads them anymore.)

PRAGMA defer_foreign_keys = true;

-- ── budget_setup rebuild: drop inline UNIQUE(user_id), add archive columns ──
-- SQLite can't drop a column-level UNIQUE constraint, so rebuild the table.

CREATE TABLE budget_setup_new (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  budget_method        TEXT NOT NULL
                         CHECK (budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom')),
  setup_version        INTEGER NOT NULL DEFAULT 1,
  monthly_income_cents INTEGER,
  method_data          TEXT NOT NULL DEFAULT '{}',
  completed_at         TEXT,
  -- Archive pattern: a method change stamps these instead of deleting the
  -- row. archived_at IS NULL = the user's single ACTIVE setup.
  archived_at          TEXT,
  archived_reason      TEXT
                         CHECK (archived_reason IS NULL
                                OR archived_reason IN ('method_change','coach_reset','user_request','abandoned')),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO budget_setup_new
  (id, user_id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, created_at, updated_at)
SELECT
  id, user_id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, created_at, updated_at
FROM budget_setup;

DROP TABLE budget_setup;
ALTER TABLE budget_setup_new RENAME TO budget_setup;

CREATE INDEX IF NOT EXISTS idx_budget_setup_method ON budget_setup(budget_method);
-- One ACTIVE setup per user — the upsert in lib/budget-methods/setup.ts
-- targets this partial index (ON CONFLICT(user_id) WHERE archived_at IS NULL).
CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_setup_active_user
  ON budget_setup(user_id) WHERE archived_at IS NULL;
-- Archived-history lookups (restore offer) scan by user.
CREATE INDEX IF NOT EXISTS idx_budget_setup_user ON budget_setup(user_id);

-- ── Method change history (append-only) ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS budget_method_history (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  from_method     TEXT,                -- NULL on first setup and on restores
  to_method       TEXT NOT NULL,
  changed_by      TEXT NOT NULL CHECK (changed_by IN ('user','coach')),
  budget_setup_id TEXT,                -- the setup row archived by this change (NULL if none)
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_method_history_user
  ON budget_method_history(user_id, created_at);

-- ── Coach "method changed — review recommended" flag ────────────────────────

ALTER TABLE coach_connections ADD COLUMN method_changed_at TEXT;
ALTER TABLE coach_connections ADD COLUMN method_changed_reviewed INTEGER NOT NULL DEFAULT 0;
