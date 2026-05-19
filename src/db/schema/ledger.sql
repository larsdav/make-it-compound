-- compound-ledger D1 schema (current shard)
-- Holds: transactions only. Highest-volume table — sharded by LedgerRouter.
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
  merchant_name_normalized TEXT, -- Workers AI categorization output
  category                 TEXT, -- Workers AI category (separate from category_id)
  ai_confidence            TEXT CHECK (ai_confidence IN ('high','medium','low')),
  name                     TEXT NOT NULL,
  pending                  INTEGER NOT NULL DEFAULT 0,
  notes                    TEXT,
  plaid_transaction_id     TEXT UNIQUE,
  is_manual                INTEGER NOT NULL DEFAULT 0,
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
