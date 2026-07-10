-- Apply to: compound-ledger
-- 0133: guard transactions_fts_au so it only re-indexes on a content change
-- (perf audit 2026-07-10).
--
-- transactions_fts is an FTS5 virtual table over two TOKENIZED columns —
-- name and merchant_name (user_id and transaction_id are declared UNINDEXED:
-- stored for filtering, never part of the full-text index):
--
--   CREATE VIRTUAL TABLE transactions_fts USING fts5(
--     name, merchant_name, user_id UNINDEXED, transaction_id UNINDEXED, ...);
--
-- transactions_fts_au fires AFTER UPDATE ON transactions and unconditionally
-- DELETE+INSERTs the FTS row — on EVERY update, regardless of which column
-- changed. Two hot paths update transactions without ever touching name or
-- merchant_name:
--   • Plaid pending→posted promotion (lib/plaid/sync.ts) —
--     `SET pending = 0, plaid_transaction_id = ?, updated_at = ?`
--   • Enrich drain backfill (src/workers/cron/enrich-drain.ts) —
--     `SET merchant_entity_id = ..., counterparty_entity_id = ...,
--          merchant_logo_url = ..., merchant_name_normalized = ..., updated_at = ?`
--     (merchant_name_normalized is a DIFFERENT column from the FTS-indexed
--     merchant_name — Enrich's clean-name backfill never touches the latter)
-- Every category edit, note edit, one-off flag toggle, etc. is the same
-- story — none of transactions' other ~15 columns are ever written back into
-- transactions_fts, so re-indexing on their account is pure waste: a DELETE
-- + an FTS5 tokenize-and-INSERT for content that didn't change, on every
-- single transactions UPDATE.
--
-- Fix: add a WHEN guard covering exactly the two indexed columns the INSERT
-- actually writes (name, merchant_name — user_id/transaction_id are
-- UNINDEXED and never mutated post-insert by any code path). `IS NOT` (not
-- `!=`) so a NULL <-> non-NULL transition on either column is still caught
-- (`!=` against a NULL operand evaluates to NULL, not TRUE, and would
-- silently suppress the reindex).
--
-- The trigger body is unchanged from the original (src/db/schema/ledger.sql) —
-- same DELETE, same INSERT, same column list and values.

DROP TRIGGER IF EXISTS transactions_fts_au;

CREATE TRIGGER IF NOT EXISTS transactions_fts_au AFTER UPDATE ON transactions
WHEN old.name IS NOT new.name OR old.merchant_name IS NOT new.merchant_name
BEGIN
  DELETE FROM transactions_fts WHERE transaction_id = old.id;
  INSERT INTO transactions_fts (name, merchant_name, user_id, transaction_id)
  VALUES (COALESCE(new.name,''), COALESCE(new.merchant_name,''), new.user_id, new.id);
END;
