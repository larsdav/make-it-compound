-- Migration 0023 — account_holdings on compound-ledger.
-- Apply to: compound-ledger
--
-- Per-user holdings table: one row per (account, symbol) tuple. Drives
-- the investment-account projection card. Holdings are user-entered
-- (no Plaid Investments product); shares + cost_basis are manual.
--
-- Apply on compound-ledger:
--   wrangler d1 execute compound-ledger     --remote --file=0023_account_holdings.sql
--   wrangler d1 execute compound-ledger-dev --remote --file=0023_account_holdings.sql
--
-- FK NOTE: accounts lives in compound-core, not compound-ledger, so we
-- can't add a REFERENCES clause. Application code validates the
-- (user_id, account_id) pair before insert.

CREATE TABLE IF NOT EXISTS account_holdings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  household_id    TEXT,
  account_id      TEXT NOT NULL,
  symbol          TEXT NOT NULL,                          -- uppercase ticker
  shares          REAL NOT NULL CHECK (shares > 0),       -- fractional shares allowed
  cost_basis_cents INTEGER,                               -- nullable — optional input
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Primary query: list all holdings for an account.
CREATE INDEX IF NOT EXISTS idx_account_holdings_account
  ON account_holdings(user_id, account_id);

-- Household-wide aggregation: sum value across the household.
CREATE INDEX IF NOT EXISTS idx_account_holdings_household
  ON account_holdings(COALESCE(household_id, user_id), symbol);

-- One row per (account, symbol) — adding more shares of VTSAX should
-- UPDATE the existing row, not create a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_account_holdings_account_symbol
  ON account_holdings(account_id, symbol);
