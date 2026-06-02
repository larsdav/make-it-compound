-- Migration 0025 — Plaid Investments holdings support (compound-ledger).
-- Apply to: compound-ledger
--
-- Today: account_holdings rows are all manual (user types in symbol +
-- shares on /app/accounts). Plaid Investments is now wired (gated by
-- PLAID_INVESTMENTS_ENABLED) and auto-syncs broker holdings from Plaid
-- on /investments/holdings/get + HOLDINGS:DEFAULT_UPDATE webhook.
--
-- Plaid-sourced rows need:
--   • source            — discriminator so the UI knows to hide manual edit
--   • plaid_security_id — Plaid's stable security ID (CUSIP/ISIN-derived).
--                          Used to dedup across syncs even when Plaid
--                          returns a different ticker variant.
--   • last_synced_at    — staleness signal for "data updated <time>"
--   • institution_price_cents / institution_value_cents — Plaid's reported
--                          per-share price + total value at last sync.
--                          Lets us show "currently worth $X" without
--                          waiting for fund_metrics to refresh.
--
-- Manual rows keep source=NULL (treated as 'manual') by the app. The new
-- columns are all NULL for existing rows; no backfill needed.
--
-- Apply: compound-ledger + compound-ledger-dev
--   npx wrangler d1 execute compound-ledger     --remote --file=src/db/migrations/0025_plaid_holdings.sql
--   npx wrangler d1 execute compound-ledger-dev --remote --file=src/db/migrations/0025_plaid_holdings.sql

ALTER TABLE account_holdings ADD COLUMN source                    TEXT;
ALTER TABLE account_holdings ADD COLUMN plaid_security_id         TEXT;
ALTER TABLE account_holdings ADD COLUMN last_synced_at            TEXT;
ALTER TABLE account_holdings ADD COLUMN institution_price_cents   INTEGER;
ALTER TABLE account_holdings ADD COLUMN institution_value_cents   INTEGER;

-- Indexed lookup: "all Plaid-sourced holdings for this account" — used by
-- the sync upsert to find existing rows to update (partial index keeps
-- the index small; manual rows don't need it).
CREATE INDEX IF NOT EXISTS idx_account_holdings_plaid_security
  ON account_holdings(account_id, plaid_security_id)
  WHERE plaid_security_id IS NOT NULL;
