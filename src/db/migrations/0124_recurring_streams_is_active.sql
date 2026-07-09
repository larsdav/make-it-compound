-- Migration 0124: recurring_streams.is_active (compound-ledger)
-- Apply to: compound-ledger
--
-- Plaid's stream `status` is detection CONFIDENCE (MATURE / EARLY_DETECTION /
-- TOMBSTONED) — not liveness. A finished stream (loan paid off, subscription
-- ended long ago) stays MATURE forever with `is_active: false`. The sync
-- parsed is_active but never stored it, so dead streams fed the dashboard
-- "upcoming bills" list and the Safe-to-Spend math at their LAST amount — for
-- a loan payoff, the entire remaining balance (the 2026-07-09 "$23,792 over
-- your safe-to-spend" incident: a $20,756.42 Capital One payoff from 2025-06
-- counted as an upcoming bill every day).
--
-- Adds the column, backfills from the raw Plaid payload we already store
-- (json_extract returns 1/0 for JSON booleans), and leaves rows whose payload
-- predates the field as NULL — readers treat NULL as active (fail open, same
-- behavior as before this migration).

ALTER TABLE recurring_streams ADD COLUMN is_active INTEGER;

UPDATE recurring_streams
SET is_active = json_extract(raw_json, '$.is_active')
WHERE raw_json IS NOT NULL;
