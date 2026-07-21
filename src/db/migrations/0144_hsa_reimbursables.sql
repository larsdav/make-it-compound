-- Migration 0144 — hsa_reimbursables (HSA vault, Phase A).
-- Apply to: compound-core
--
-- The HSA "shoebox" ledger: qualified medical expenses paid OUT OF POCKET
-- (not from the HSA), each one a future tax-free reimbursement claim. The
-- vault's headline number is SUM(amount_cents) WHERE status='unreimbursed'
-- — how much the user could withdraw from their HSA tax-free today, with
-- receipt evidence to defend it.
--
-- Design notes (contract: specs/financial-planning.md §HSA vault):
--   • transaction_id is a CROSS-DB reference (transactions live in
--     compound-ledger) — validated in app code, no FK, same rule as
--     transaction_attachments (0137). NULLABLE: cash/legacy expenses that
--     never hit a linked account are enterable by hand.
--   • attachment_id links the receipt evidence (transaction_attachments,
--     same DB → real FK). SET NULL on attachment delete — losing the
--     receipt weakens the claim but must not silently erase the expense.
--   • amount_cents is the ELIGIBLE portion, not necessarily the full
--     transaction amount (a pharmacy run can be half groceries).
--   • One reimbursable per transaction (partial eligibility is expressed
--     via amount_cents, never via multiple rows) — partial unique index.
--   • Two statuses only: 'unreimbursed' | 'reimbursed'. A mistaken tag is
--     DELETEd (the underlying transaction + receipt are untouched); we
--     don't keep an 'excluded' graveyard.
--   • Household-scoped reads via sharedResourceWhere (goals/debts pattern);
--     writes stay per-caller user_id.
--   • Rows survive Plaid item disconnect and account deletion of the
--     source account — the claim is against the IRS clock, not the bank
--     connection. User-account deletion cascades via profiles FK.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0144_hsa_reimbursables.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0144_hsa_reimbursables.sql

CREATE TABLE IF NOT EXISTS hsa_reimbursables (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id   TEXT,
  transaction_id TEXT,          -- cross-DB (compound-ledger); NULL = manual/cash entry
  attachment_id  TEXT REFERENCES transaction_attachments(id) ON DELETE SET NULL,
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  service_date   TEXT NOT NULL, -- YYYY-MM-DD (date of service, not tag date)
  provider       TEXT,          -- provider/merchant label, usually from the txn
  status         TEXT NOT NULL DEFAULT 'unreimbursed'
                   CHECK (status IN ('unreimbursed','reimbursed')),
  reimbursed_at  TEXT,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Vault list: household reads filtered by status, newest service first.
CREATE INDEX IF NOT EXISTS idx_hsa_reimb_user_status
  ON hsa_reimbursables(user_id, status, service_date DESC);
CREATE INDEX IF NOT EXISTS idx_hsa_reimb_household
  ON hsa_reimbursables(household_id) WHERE household_id IS NOT NULL;
-- One claim per transaction.
CREATE UNIQUE INDEX IF NOT EXISTS idx_hsa_reimb_txn
  ON hsa_reimbursables(transaction_id) WHERE transaction_id IS NOT NULL;
