-- Migration 0082 — add 'property' and 'vehicle' to the accounts subtype CHECK.
-- Apply to: compound-core
--
-- Dedicated illiquid-asset subtypes for manual accounts (home value, vehicles),
-- competitive-matrix gap #2 residual. They live under type='other' so the
-- Plaid type funnel (app/api/plaid/exchange/route.ts PLAID_TYPE_TO_DB) is
-- untouched; net-worth asset totals pick them up via isAssetAccount
-- (schemas/domain/account.ts). Liquid/FI math intentionally ignores them.
--
-- SQLite does not support ALTER TABLE … MODIFY CONSTRAINT, so we use the
-- standard table-rebuild pattern (create new → copy → drop old → rename),
-- identical to migrations 0052 / 0055 / 0064 / 0077.

CREATE TABLE accounts_new (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                     TEXT NOT NULL,
  mask                     TEXT,
  type                     TEXT NOT NULL
                             CHECK (type IN ('depository','credit','loan','investment','other')),
  subtype                  TEXT NOT NULL
                             CHECK (subtype IN ('checking','savings','credit card','auto','mortgage',
                                                'student','home equity','money market','cd',
                                                'property','vehicle','other')),
  institution_name         TEXT,
  institution_id           TEXT,
  current_balance_cents    INTEGER NOT NULL DEFAULT 0,
  available_balance_cents  INTEGER,
  is_manual                INTEGER NOT NULL DEFAULT 0,
  plaid_account_id         TEXT,
  plaid_item_id            TEXT,
  balance_updated_at       TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO accounts_new SELECT * FROM accounts;

DROP TABLE accounts;

ALTER TABLE accounts_new RENAME TO accounts;

CREATE INDEX IF NOT EXISTS idx_accounts_user_id           ON accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_accounts_plaid_account_id  ON accounts(plaid_account_id)
  WHERE plaid_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_accounts_plaid_item_id     ON accounts(plaid_item_id)
  WHERE plaid_item_id IS NOT NULL;
