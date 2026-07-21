-- Apply to: compound-ledger
-- Migration 0140: Plaid enrichment capture (location, payment_channel, PFC
-- confidence, full counterparty data) + recurring-stream liveness signals.
--
-- Plaid's /transactions/sync response already carries location (address/
-- city/region/lat/lon), a full counterparties[] array (e.g. DoorDash the
-- marketplace vs. Burger King the actual merchant — today lib/plaid/
-- enrich.ts only ever persists counterparties[0], for rule-keying, not
-- display), payment_channel, full datetime, and personal_finance_category.
-- confidence_level — none of it stored today (silently discarded on the
-- PlaidTx cast in lib/plaid/sync.ts). Mirrors on the recurring side:
-- personal_finance_category.confidence_level and is_user_modified aren't in
-- the PlaidRecurringStream type at all, and last_user_modified_datetime IS
-- declared there but never actually read anywhere — a dead field until now.
--
-- Queryable fields get columns; everything else (full counterparties[],
-- location.address/postal_code/store_number, the PFC icon url, transaction_
-- type/code, website) goes into one enrichment_data JSON blob, mirroring the
-- budget_setup.method_data precedent — avoids a migration every time Plaid
-- adds another enrichment field. pfc_primary/pfc_detailed are persisted (not
-- just confidence) because budget-method bucket mapping runs LAZY, at
-- dashboard-read time, long after the sync-time PFC pass ran.

ALTER TABLE transactions ADD COLUMN location_city TEXT;
ALTER TABLE transactions ADD COLUMN location_region TEXT;
ALTER TABLE transactions ADD COLUMN location_country TEXT;
ALTER TABLE transactions ADD COLUMN location_lat REAL;
ALTER TABLE transactions ADD COLUMN location_lon REAL;
ALTER TABLE transactions ADD COLUMN payment_channel TEXT;
ALTER TABLE transactions ADD COLUMN txn_datetime TEXT;
ALTER TABLE transactions ADD COLUMN authorized_datetime TEXT;
ALTER TABLE transactions ADD COLUMN pfc_primary TEXT;
ALTER TABLE transactions ADD COLUMN pfc_detailed TEXT;
ALTER TABLE transactions ADD COLUMN pfc_confidence TEXT;
ALTER TABLE transactions ADD COLUMN enrichment_data TEXT;

ALTER TABLE recurring_streams ADD COLUMN pfc_confidence TEXT;
ALTER TABLE recurring_streams ADD COLUMN is_user_modified INTEGER;
ALTER TABLE recurring_streams ADD COLUMN last_user_modified_at TEXT;
