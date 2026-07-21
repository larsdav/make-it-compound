-- compound-ledger D1 schema (current shard)
-- Holds: transactions (+ transactions_fts full-text index), the permanent
-- transaction_monthly_summary aggregate, transfer_pairs, account_holdings,
-- and recurring_streams. transactions is the highest-volume table — access
-- goes through the lib/db/ledger.ts seam (ledgerForUser; user-hash BUCKET_MAP
-- when sharded).
--
-- Cross-DB FKs are NOT enforced by D1. user_id, account_id, category_id all
-- reference compound-core; integrity is maintained by the app layer.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS transactions (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL,
  account_id               TEXT NOT NULL,
  category_id              TEXT,
  date                     TEXT NOT NULL, -- YYYY-MM-DD
  amount_cents             INTEGER NOT NULL,
  merchant_name            TEXT,
  merchant_name_normalized TEXT, -- Enrich's clean merchant name (Amazon vs AMZN MKTP US*...)
  -- `category` text column dropped in migration 0027. Use category_id +
  -- JOIN to categories.name. The text column was AI-era denormalization
  -- that diverged from the FK once users started correcting categories.
  ai_confidence            TEXT CHECK (ai_confidence IN ('high','medium','low')),
  category_source          TEXT CHECK (category_source IN ('system','rule','pfc','ai','user') OR category_source IS NULL),
  merchant_logo_url        TEXT,                         -- From Plaid Enrich's merchant_intelligence cache or Plaid transaction logo_url
  merchant_entity_id       TEXT,                         -- Plaid Enrich entity (migration 0024) — preferred rule key
  counterparty_entity_id   TEXT,                         -- Plaid Enrich counterparty (migration 0024) — for pass-throughs
  name                     TEXT NOT NULL,
  pending                  INTEGER NOT NULL DEFAULT 0,
  notes                    TEXT,
  plaid_transaction_id     TEXT UNIQUE,
  is_manual                INTEGER NOT NULL DEFAULT 0,
  -- User-marked one-off (migration 0067). Excluded from the savings-rate +
  -- health-score math (lib/savings/rate.ts, weekly-score.ts) but NOT from
  -- spending charts / budgets, so a genuine emergency-fund spend doesn't drag
  -- the rate while still showing as real spending.
  excluded_from_rate       INTEGER NOT NULL DEFAULT 0,
  -- Plaid enrichment (migration 0140). location_* + payment_channel + the two
  -- datetimes are queryable columns; pfc_primary/pfc_detailed/pfc_confidence
  -- persist Plaid's own classifier signal for the LAZY budget-method mapping
  -- read path (sync time has already passed by then). enrichment_data is one
  -- JSON blob for everything else Plaid returns (full counterparties[],
  -- location.address/postal_code/store_number, PFC icon url, transaction_
  -- type/code, website) — queryable fields get columns, the rest lives here so
  -- a new Plaid enrichment field never needs its own migration.
  location_city            TEXT,
  location_region          TEXT,
  location_country         TEXT,
  location_lat             REAL,
  location_lon             REAL,
  payment_channel          TEXT,                         -- 'in store' | 'online' | 'other'
  txn_datetime              TEXT,                         -- Plaid `datetime`, full timestamp
  authorized_datetime       TEXT,
  pfc_primary               TEXT,
  pfc_detailed              TEXT,
  pfc_confidence            TEXT,                         -- Plaid personal_finance_category.confidence_level
  enrichment_data           TEXT,                         -- JSON blob, see above
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Primary access pattern: "this user's transactions, most recent first"
CREATE INDEX IF NOT EXISTS idx_transactions_user_date
  ON transactions(user_id, date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_account
  ON transactions(account_id, date DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_user_category
  ON transactions(user_id, category_id, date DESC) WHERE category_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_pending
  ON transactions(user_id) WHERE pending = 1;

CREATE INDEX IF NOT EXISTS idx_transactions_plaid_id
  ON transactions(plaid_transaction_id) WHERE plaid_transaction_id IS NOT NULL;

-- Entity-id back-apply lookup (migration 0024). Lets the "user changes
-- category → propagate to every other transaction from this merchant"
-- path use an indexed equality match instead of LIKE on UPPER(merchant_name).
CREATE INDEX IF NOT EXISTS idx_transactions_user_entity
  ON transactions(user_id, merchant_entity_id)
  WHERE merchant_entity_id IS NOT NULL;

-- ── FTS5 full-text-search index ──────────────────────────────────────────
-- D1 supports SQLite's FTS5 virtual-table type. transactions_fts holds the
-- tokenized name + merchant_name for every row in transactions, kept in
-- sync by the triggers below. /app/transactions search uses MATCH against
-- this table — milliseconds regardless of corpus size, vs the LIKE scan
-- it replaces.

CREATE VIRTUAL TABLE IF NOT EXISTS transactions_fts USING fts5(
  name,
  merchant_name,
  user_id        UNINDEXED,
  transaction_id UNINDEXED,
  tokenize = "unicode61 remove_diacritics 2"
);

CREATE TRIGGER IF NOT EXISTS transactions_fts_ai AFTER INSERT ON transactions
BEGIN
  INSERT INTO transactions_fts (name, merchant_name, user_id, transaction_id)
  VALUES (COALESCE(new.name,''), COALESCE(new.merchant_name,''), new.user_id, new.id);
END;
CREATE TRIGGER IF NOT EXISTS transactions_fts_ad AFTER DELETE ON transactions
BEGIN
  DELETE FROM transactions_fts WHERE transaction_id = old.id;
END;
-- Guarded to re-index only when a tokenized column (name/merchant_name)
-- actually changed (migration 0133) — most transactions UPDATEs (Plaid
-- pending→posted promotion, Enrich merchant backfill, category/notes edits)
-- touch neither, so the unconditional DELETE+INSERT was pure waste on every
-- write. `IS NOT` (not `!=`) so a NULL <-> non-NULL transition still fires.
CREATE TRIGGER IF NOT EXISTS transactions_fts_au AFTER UPDATE ON transactions
WHEN old.name IS NOT new.name OR old.merchant_name IS NOT new.merchant_name
BEGIN
  DELETE FROM transactions_fts WHERE transaction_id = old.id;
  INSERT INTO transactions_fts (name, merchant_name, user_id, transaction_id)
  VALUES (COALESCE(new.name,''), COALESCE(new.merchant_name,''), new.user_id, new.id);
END;

-- ── Permanent monthly aggregates (survive the 24-month archive) ──────────
-- One row per (user, month, category). Populated by the nightly archive
-- job at the moment raw transactions are moved to R2; the table itself is
-- never deleted. Drives any analytics/report that needs to look further
-- back than the 24-month hot window.
--
-- category_key is the category_id, or the literal '__uncat__' for rows
-- with NULL category. SQLite PRIMARY KEY with NULL columns does not
-- enforce uniqueness, so we use a sentinel string instead.
--
-- Amount sign convention follows Plaid: positive = outflow, negative = inflow.

CREATE TABLE IF NOT EXISTS transaction_monthly_summary (
  user_id      TEXT NOT NULL,
  month        TEXT NOT NULL,  -- YYYY-MM
  category_key TEXT NOT NULL,  -- category_id, or '__uncat__'
  txn_count    INTEGER NOT NULL,
  total_cents  INTEGER NOT NULL,  -- signed sum
  spend_cents  INTEGER NOT NULL,  -- sum of positive (outflows)
  income_cents INTEGER NOT NULL,  -- sum of negative magnitudes (inflows, stored as positive)
  archived_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, month, category_key)
);

CREATE INDEX IF NOT EXISTS idx_tms_user_month
  ON transaction_monthly_summary(user_id, month DESC);

-- ── transfer_pairs ───────────────────────────────────────────────────────
-- Links the two legs of an account-to-account transfer so the UI can show
-- a single "$X from A → B" item, the budget can exclude the moved money
-- cleanly, and false pairings can be undone without losing the txns.
-- See migration 0020. Sign convention: outflow_txn.amount_cents > 0,
-- inflow_txn.amount_cents < 0, and amount_cents on this row = |either|.

CREATE TABLE IF NOT EXISTS transfer_pairs (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  outflow_txn_id  TEXT,
  inflow_txn_id   TEXT,
  amount_cents    INTEGER NOT NULL,
  detected_via    TEXT NOT NULL
                    CHECK (detected_via IN ('plaid','heuristic','manual')),
  confidence      TEXT NOT NULL
                    CHECK (confidence IN ('high','medium','low')),
  status          TEXT NOT NULL
                    CHECK (status IN ('confirmed','suggested','rejected')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at    TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_pairs_outflow_confirmed
  ON transfer_pairs(outflow_txn_id)
  WHERE outflow_txn_id IS NOT NULL AND status = 'confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_pairs_inflow_confirmed
  ON transfer_pairs(inflow_txn_id)
  WHERE inflow_txn_id IS NOT NULL AND status = 'confirmed';
CREATE INDEX IF NOT EXISTS idx_transfer_pairs_user_status
  ON transfer_pairs(user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfer_pairs_outflow
  ON transfer_pairs(outflow_txn_id) WHERE outflow_txn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transfer_pairs_inflow
  ON transfer_pairs(inflow_txn_id) WHERE inflow_txn_id IS NOT NULL;

-- Migration 0023 — account_holdings on compound-ledger.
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
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL,
  household_id             TEXT,
  account_id               TEXT NOT NULL,
  symbol                   TEXT NOT NULL,                 -- uppercase ticker
  shares                   REAL NOT NULL CHECK (shares > 0),
  cost_basis_cents         INTEGER,                       -- nullable, manual input only
  notes                    TEXT,
  source                   TEXT,                          -- migration 0025: 'plaid' | NULL (manual)
  plaid_security_id        TEXT,                          -- migration 0025: stable Plaid security key
  last_synced_at           TEXT,                          -- migration 0025: most recent Plaid sync timestamp
  institution_price_cents  INTEGER,                       -- migration 0025: per-share price from Plaid
  institution_value_cents  INTEGER,                       -- migration 0025: total value from Plaid
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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

-- Plaid-sourced holding lookup (migration 0025). Drives the sync upsert
-- when Plaid changes a ticker but the security_id stays stable.
CREATE INDEX IF NOT EXISTS idx_account_holdings_plaid_security
  ON account_holdings(account_id, plaid_security_id)
  WHERE plaid_security_id IS NOT NULL;

-- ── recurring_streams (migrations 0062 + 0063 + 0124 + 0140) ───────────────
-- Plaid Recurring Transactions streams (outflow/inflow subscriptions + bills)
-- cached per user. Enriches the heuristic recurring detector in
-- lib/recurring.ts. merchant_entity_id added by 0063 for entity-keyed lookups;
-- is_active added by 0124 (Plaid liveness — status alone is detection
-- confidence, so a paid-off loan stays MATURE with is_active=false).
-- pfc_confidence/is_user_modified/last_user_modified_at added by 0140.
CREATE TABLE IF NOT EXISTS recurring_streams (
  id                   TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id              TEXT NOT NULL,
  account_id           TEXT NOT NULL,           -- our internal accounts.id
  plaid_stream_id      TEXT NOT NULL,           -- Plaid's stable stream_id
  stream_type          TEXT NOT NULL CHECK (stream_type IN ('outflow', 'inflow')),
  merchant_name        TEXT,
  description          TEXT NOT NULL,
  status               TEXT NOT NULL,           -- MATURE | EARLY_DETECTION | UNKNOWN | TOMBSTONED
  frequency            TEXT NOT NULL,           -- WEEKLY | BIWEEKLY | SEMI_MONTHLY | MONTHLY | ANNUALLY | UNKNOWN
  average_amount_cents INTEGER NOT NULL DEFAULT 0,
  last_amount_cents    INTEGER NOT NULL DEFAULT 0,
  pfc_primary          TEXT,
  pfc_detailed         TEXT,
  first_date           TEXT,                    -- YYYY-MM-DD
  last_date            TEXT,                    -- YYYY-MM-DD
  next_date            TEXT,                    -- YYYY-MM-DD, may be null
  raw_json             TEXT,
  merchant_entity_id   TEXT,                    -- Plaid Enrich entity (migration 0063) — preferred rule key
  is_active            INTEGER,                 -- Plaid stream liveness (0124); NULL = pre-column row, treated active
  pfc_confidence       TEXT,                    -- Plaid personal_finance_category.confidence_level (migration 0140)
  is_user_modified     INTEGER,                 -- Plaid is_user_modified (0140) — user edited this stream at Plaid's end
  last_user_modified_at TEXT,                   -- Plaid last_user_modified_datetime (0140)
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS recurring_streams_user_type_idx
  ON recurring_streams (user_id, stream_type);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_streams_plaid_id_idx
  ON recurring_streams (user_id, plaid_stream_id);
CREATE INDEX IF NOT EXISTS recurring_streams_account_idx
  ON recurring_streams (account_id);
CREATE INDEX IF NOT EXISTS recurring_streams_entity_idx
  ON recurring_streams (user_id, merchant_entity_id)
  WHERE merchant_entity_id IS NOT NULL;

