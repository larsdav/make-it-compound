-- Migration 0062: recurring_streams (compound-ledger)
-- Apply to: compound-ledger
--
-- Stores Plaid's /transactions/recurring/get stream data per user/account.
-- A stream is Plaid's canonical detection of a recurring charge or deposit —
-- identified by a stable stream_id that persists across syncs. We store the
-- stream and let lib/recurring.ts use it to enrich (and eventually replace)
-- the heuristic detection.
--
-- Target DB: compound-ledger
-- Gated by: PLAID_RECURRING_ENABLED env var

CREATE TABLE IF NOT EXISTS recurring_streams (
  id                   TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id              TEXT NOT NULL,
  account_id           TEXT NOT NULL,           -- our internal accounts.id
  plaid_stream_id      TEXT NOT NULL,           -- Plaid's stable stream_id
  stream_type          TEXT NOT NULL CHECK (stream_type IN ('outflow', 'inflow')),

  -- Plaid classification
  merchant_name        TEXT,
  description          TEXT NOT NULL,
  status               TEXT NOT NULL,           -- MATURE | EARLY_DETECTION | UNKNOWN | TOMBSTONED
  frequency            TEXT NOT NULL,           -- WEEKLY | BIWEEKLY | SEMI_MONTHLY | MONTHLY | ANNUALLY | UNKNOWN

  -- Amounts (cents, absolute value)
  average_amount_cents INTEGER NOT NULL DEFAULT 0,
  last_amount_cents    INTEGER NOT NULL DEFAULT 0,

  -- Plaid personal_finance_category
  pfc_primary          TEXT,
  pfc_detailed         TEXT,

  -- Date range Plaid has observed
  first_date           TEXT,                    -- YYYY-MM-DD
  last_date            TEXT,                    -- YYYY-MM-DD
  -- Plaid's predicted next occurrence
  next_date            TEXT,                    -- YYYY-MM-DD, may be null

  -- Raw Plaid payload for forward-compat (don't query this — use the columns)
  raw_json             TEXT,

  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Primary lookup: per-user list for lib/recurring.ts enrichment
CREATE INDEX IF NOT EXISTS recurring_streams_user_type_idx
  ON recurring_streams (user_id, stream_type);

-- Upsert key: stable Plaid stream_id per user (stream_ids are item-scoped,
-- not globally unique, so scope by user_id to be safe)
CREATE UNIQUE INDEX IF NOT EXISTS recurring_streams_plaid_id_idx
  ON recurring_streams (user_id, plaid_stream_id);

-- Account lookup: invalidate / re-sync when an account is removed
CREATE INDEX IF NOT EXISTS recurring_streams_account_idx
  ON recurring_streams (account_id);
