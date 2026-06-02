-- Migration 0015 — add merchant_logo_url to transactions (compound-ledger).
-- Apply to: compound-ledger
--
-- Most beloved budgeting apps (Copilot, Monarch, Rocket Money) render a
-- color logo for each transaction. Compound currently shows category
-- icons only, which makes the transaction list feel generic. Adding a
-- logo column lets sync populate it once (from Plaid's `logo_url` when
-- available, fall back to a Clearbit-style domain guess) and the UI
-- reads it with zero per-render network cost.
--
-- Nullable. The UI falls back to the category icon when null.

ALTER TABLE transactions ADD COLUMN merchant_logo_url TEXT;
