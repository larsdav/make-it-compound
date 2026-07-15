-- Apply to: compound-core
-- Receipt Inbox (2026-07-15): capture-first receipts — photograph/upload a
-- receipt with NO transaction chosen; the vision extraction (0138 pipeline)
-- runs immediately and the server suggests matching transactions (amount
-- within max($1,2%), date ±3 days). Rows keep the same lifecycle as
-- transaction_attachments: R2 object under receipts/<userId>/inbox/<id>.<ext>
-- (covered by the deletion sweep's receipts/<userId>/ prefix), metadata
-- cascades off profiles. On match, a transaction_attachments row is created
-- pointing at the SAME R2 object and the inbox row flips to 'matched'
-- (kept for audit; never re-listed). 'dismissed' rows are hard-deleted with
-- their object at dismiss time — the status value exists only as a CHECK
-- domain for forward-compat.

CREATE TABLE IF NOT EXISTS receipt_inbox (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  r2_key            TEXT NOT NULL,
  filename          TEXT NOT NULL,
  content_type      TEXT NOT NULL,
  size_bytes        INTEGER NOT NULL,
  extraction_status TEXT,
  extraction_json   TEXT,
  status            TEXT NOT NULL DEFAULT 'unmatched'
                      CHECK (status IN ('unmatched','matched','dismissed')),
  matched_attachment_id TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_receipt_inbox_user_status
  ON receipt_inbox(user_id, status, created_at DESC);
