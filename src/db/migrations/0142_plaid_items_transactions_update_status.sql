-- Apply to: compound-core
-- Migration 0142: plaid_items.transactions_update_status.
--
-- Plaid's /transactions/sync response carries a top-level
-- transactions_update_status ('INITIAL_UPDATE_COMPLETE' while the recent
-- window is ready but the historical backfill is still catching up, then
-- 'HISTORICAL_UPDATE_COMPLETE' once it's done) that was never captured —
-- silently discarded on every incremental sync. Persisting it lets the
-- accounts page / mobile account card show "Importing transaction history…"
-- instead of a freshly-linked bank just looking done with a short list.
--
-- Only incrementalSync/syncOnePage's incremental branch ever see this field
-- (it's /transactions/sync-only; the legacy /transactions/get initial-mode
-- path used for the first 24-month backfill doesn't return it) — see
-- lib/plaid/sync.ts. NULL means either a pre-migration row or an item that
-- hasn't completed its first incremental page yet; never treated as
-- "importing" (only an explicit non-complete status is).

ALTER TABLE plaid_items ADD COLUMN transactions_update_status TEXT;
