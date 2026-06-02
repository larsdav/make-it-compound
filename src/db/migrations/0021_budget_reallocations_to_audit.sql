-- Migration 0021 — move budget_reallocations to compound-audit.
-- Apply to: compound-audit
--
-- budget_reallocations is an append-only audit ledger ("user X moved
-- $Y from cat A to cat B"). Belongs next to audit_log, not in core
-- with live app state. Moving it reduces compound-core's growth
-- footprint and groups audit-style data together.
--
-- This migration is SPLIT — it applies different DDL to different DBs:
--   * compound-audit: CREATE TABLE + indexes
--   * compound-core:  DROP TABLE + indexes (only after backfill + code
--                     deploy)
--
-- DO NOT run the second half on compound-audit. The migration runner
-- is per-database; you'll execute the right block manually:
--
--   # 1. Create on audit (both envs):
--   wrangler d1 execute compound-audit     --remote --file=0021_budget_reallocations_to_audit.sql
--   wrangler d1 execute compound-audit-dev --remote --file=0021_budget_reallocations_to_audit.sql
--
--   # 2. Backfill (out-of-band):
--   wrangler d1 export   compound-core     --remote --table=budget_reallocations --no-schema --output=/tmp/breallocs.sql
--   wrangler d1 execute  compound-audit    --remote --file=/tmp/breallocs.sql
--   (repeat for -dev)
--
--   # 3. Deploy code change (the INSERT now targets DB_AUDIT)
--
--   # 4. Smoke-test, then drop from core:
--   wrangler d1 execute compound-core     --remote --file=0021b_drop_budget_reallocations_from_core.sql
--   wrangler d1 execute compound-core-dev --remote --file=0021b_drop_budget_reallocations_from_core.sql
--
-- The CREATE TABLE below drops the FKs that the core version had
-- (REFERENCES profiles / categories) — compound-audit doesn't have
-- those tables, and the FKs were defensive, not load-bearing.

CREATE TABLE IF NOT EXISTS budget_reallocations (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  household_id      TEXT,
  month             TEXT NOT NULL,
  from_category_id  TEXT NOT NULL,
  to_category_id    TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  note              TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_scope_month
  ON budget_reallocations(COALESCE(household_id, user_id), month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_to_category
  ON budget_reallocations(to_category_id, month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_from_category
  ON budget_reallocations(from_category_id, month);
