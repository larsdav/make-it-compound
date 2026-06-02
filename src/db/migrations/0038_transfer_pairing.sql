-- Migration 0020 — transfer pairing.
-- Apply to: compound-ledger
-- Run: npx wrangler d1 execute compound-ledger --remote --file=src/db/migrations/0020_transfer_pairing.sql
--
-- Why: today the only transfers that get cleanly excluded from spending are
-- the ones Plaid tags with PFC TRANSFER_IN/OUT/LOAN_PAYMENTS (handled by
-- detectSystemCategory in lib/categories/detect.ts). Two gaps:
--
--   1. Plaid sometimes labels both legs of a real account-to-account move
--      with PFC, but never groups them. The UI shows them as two separate
--      "Account transfer" rows with no visible connection. Confusing on
--      /app/transactions and impossible to "unmark" if Plaid got it wrong.
--   2. Manual transfers (Venmo to bank, manually-entered txns, transfers
--      between accounts where Plaid misses the PFC tag) currently hit the
--      budget as if they were spending on both sides — a $5k move from
--      checking → savings looks like $5k of expense AND $5k of income.
--
-- transfer_pairs links the two legs of any transfer (whether Plaid-detected
-- or heuristically matched) so:
--   • The UI can render them as a single "$5k from Checking → Savings" item
--   • Suggested-but-unconfirmed pairs can sit in an inbox for user review
--   • A rejected/false pair can be unlinked without losing the txns themselves
--
-- Lives in compound-ledger because both txn IDs are local to that DB.

CREATE TABLE IF NOT EXISTS transfer_pairs (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  outflow_txn_id  TEXT,   -- transactions.id on the source side (Plaid convention: positive amount_cents = outflow)
  inflow_txn_id   TEXT,   -- transactions.id on the destination side (negative amount_cents = inflow)
  amount_cents    INTEGER NOT NULL,    -- absolute value; legs must satisfy: outflow.amount_cents = -inflow.amount_cents = amount_cents
  detected_via    TEXT NOT NULL
                    CHECK (detected_via IN ('plaid','heuristic','manual')),
  confidence      TEXT NOT NULL
                    CHECK (confidence IN ('high','medium','low')),
  status          TEXT NOT NULL
                    CHECK (status IN ('confirmed','suggested','rejected')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at    TEXT
);

-- A given txn can only participate in ONE confirmed pair per side.
-- (suggested/rejected pairs are allowed to overlap so the user can pick.)
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_pairs_outflow_confirmed
  ON transfer_pairs(outflow_txn_id)
  WHERE outflow_txn_id IS NOT NULL AND status = 'confirmed';

CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_pairs_inflow_confirmed
  ON transfer_pairs(inflow_txn_id)
  WHERE inflow_txn_id IS NOT NULL AND status = 'confirmed';

-- Hot path: "show me this user's suggested transfers" (inbox).
CREATE INDEX IF NOT EXISTS idx_transfer_pairs_user_status
  ON transfer_pairs(user_id, status, created_at DESC);

-- Lookup by either side, so "is this txn already paired?" stays O(log n).
CREATE INDEX IF NOT EXISTS idx_transfer_pairs_outflow
  ON transfer_pairs(outflow_txn_id) WHERE outflow_txn_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transfer_pairs_inflow
  ON transfer_pairs(inflow_txn_id) WHERE inflow_txn_id IS NOT NULL;
