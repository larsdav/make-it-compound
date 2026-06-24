-- Migration 0106 — home-value (AVM) integration for property accounts.
-- Apply to: compound-core
--
-- Lets a user attach a real address to a manual property account
-- (type='other', subtype='property' — migration 0082) and have its value
-- auto-estimated by an AVM provider (RentCast today, behind the
-- lib/home-value provider abstraction). The estimated value updates the
-- account's current_balance_cents, which already flows into net worth via
-- isAssetAccount (schemas/domain/account.ts) — no net-worth code changes.
--
-- Design notes:
--   • Address is PII → stored ENCRYPTED (lib/encryption `home_value_address`
--     domain). Never store the raw address.
--   • home_value_is_manual_override: once the user edits the value by hand the
--     auto-sync must NEVER silently clobber it (AVMs are frequently disputed).
--     The refresh cron skips override rows for the balance write but may still
--     record an estimate row for history.
--   • home_value_estimates is an append-only valuation trail (RentCast's terms
--     permit retention; Zillow's would not — part of why RentCast is first).
--   • All money is integer cents. confidence is 0..1 when a provider supplies
--     it (RentCast does not — leaves it NULL and reports a range instead).
--
-- Behavioral contract: specs/home-value-integration.md (added with this work).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0106_home_value_integration.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0106_home_value_integration.sql

-- ── accounts: home-value linkage (additive, nullable / defaulted) ────────────
-- All columns are ADD COLUMN with a default or nullable, so the step-0 migrate
-- is safe to run before the worker swap (expand/contract — no destructive
-- rename/drop). Existing rows get auto_sync=0 / override=0.
ALTER TABLE accounts ADD COLUMN home_value_address_encrypted TEXT;
ALTER TABLE accounts ADD COLUMN home_value_provider          TEXT;
ALTER TABLE accounts ADD COLUMN home_value_provider_ref      TEXT;
ALTER TABLE accounts ADD COLUMN home_value_auto_sync         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN home_value_is_manual_override INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN home_value_last_synced_at    TEXT;

-- The monthly refresh cron scans for auto-sync-enabled property accounts.
CREATE INDEX IF NOT EXISTS idx_accounts_home_value_autosync
  ON accounts(home_value_auto_sync)
  WHERE home_value_auto_sync = 1;

-- ── home_value_estimates: append-only valuation history ──────────────────────
CREATE TABLE IF NOT EXISTS home_value_estimates (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- The account owner's user_id (denormalized for household-scoped reads
  -- without a join — net worth reads user_id IN (members)).
  user_id          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL,
  value_cents      INTEGER NOT NULL,
  range_low_cents  INTEGER,
  range_high_cents INTEGER,
  -- 0..1 model confidence when the provider supplies one; else NULL.
  confidence       REAL,
  -- Instant the provider computed the AVM (ISO-8601), from the estimate.
  as_of            TEXT NOT NULL,
  -- How this estimate was triggered.
  source           TEXT NOT NULL CHECK (source IN ('initial','auto','manual_refresh')),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Latest estimate(s) for an account, newest first.
CREATE INDEX IF NOT EXISTS idx_home_value_estimates_account
  ON home_value_estimates(account_id, created_at DESC);
-- Owner-scoped reads (history across a user's properties).
CREATE INDEX IF NOT EXISTS idx_home_value_estimates_user
  ON home_value_estimates(user_id, created_at DESC);
