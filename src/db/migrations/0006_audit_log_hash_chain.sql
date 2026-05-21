-- Migration 0006: audit_log hash chain (tamper-evident log)
-- Apply to: compound-audit
-- Run: npx wrangler d1 execute compound-audit --remote --file=src/db/migrations/0006_audit_log_hash_chain.sql

-- Each new row carries:
--   prev_hash — hex SHA-256 of the previous row's payload+hash (zeroes for the first row)
--   row_hash  — hex SHA-256 of THIS row's canonical payload + prev_hash
--
-- Silent deletion or in-place edit of any historical row breaks the chain
-- on every subsequent row. An auditor can re-derive row_hash for any row
-- and verify continuity end-to-end.
--
-- Trade-off: writes need to read the latest hash, so concurrent writes can
-- race. The writer wraps the insert in a transaction (read last + insert
-- new) so worst case a few rows get the same prev_hash — they re-form a
-- branched chain, still detectable as tampering if the branches don't
-- reconcile. Acceptable for an audit log where strict total order isn't
-- required, only "no row can be silently modified".

ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_log ADD COLUMN row_hash  TEXT;

CREATE INDEX IF NOT EXISTS idx_audit_log_row_hash
  ON audit_log(row_hash)
  WHERE row_hash IS NOT NULL;
