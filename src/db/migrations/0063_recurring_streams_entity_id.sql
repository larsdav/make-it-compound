-- Migration 0063: recurring_streams.merchant_entity_id (compound-ledger)
-- Apply to: compound-ledger
--
-- Plaid recurring streams carry a transaction_ids[] array but no merchant
-- entity id directly. We resolve the dominant merchant_entity_id from the
-- stream's member transactions at sync time and store it here so
-- lib/recurring.ts can match streams to heuristic bills/income by the
-- jitter-immune entity key instead of normalized merchant name.
--
-- Nullable: streams whose member transactions predate Enrich (or that we
-- couldn't resolve) fall back to normalized-name matching.

ALTER TABLE recurring_streams ADD COLUMN merchant_entity_id TEXT;

CREATE INDEX IF NOT EXISTS recurring_streams_entity_idx
  ON recurring_streams (user_id, merchant_entity_id)
  WHERE merchant_entity_id IS NOT NULL;
