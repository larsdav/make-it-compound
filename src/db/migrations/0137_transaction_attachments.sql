-- Apply to: compound-core
-- Receipt/photo attachments on transactions (2026-07-15).
-- Metadata rows live here in compound-core (same cross-DB pattern as
-- transaction_splits — the parent transaction lives in compound-ledger and
-- the pair is validated in app code). Bytes live in the PRIVATE R2 bucket
-- (R2_PRIVATE binding) under receipts/<userId>/<transactionId>/<id>.<ext> —
-- never the public bucket (CLAUDE.md R2-segregation contract).
-- Design doc: docs/receipts-attachments-plan.md.

CREATE TABLE IF NOT EXISTS transaction_attachments (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  r2_key         TEXT NOT NULL,
  filename       TEXT NOT NULL,
  content_type   TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_txn_attachments_txn  ON transaction_attachments(transaction_id);
CREATE INDEX IF NOT EXISTS idx_txn_attachments_user ON transaction_attachments(user_id);
