-- Migration 0111 — missing hot-path indexes (budget-method drilldown + coach webhook).
-- Apply to: compound-core
--
-- Four indexes that back queries which currently do a full user-scoped (or full
-- table) scan:
--
--  1-3. Budget-method bucket DRILLDOWN (lib/budget-methods/bucket-drilldown.ts):
--       each mapping table is queried by `(user_id, <bucket/category>)` to list
--       the transactions in one bucket, but only had a unique index on
--       `(user_id, transaction_id)` — so every drilldown click scanned all of a
--       user's mappings for that method.
--         • fifty_thirty_twenty_mappings  WHERE user_id IN (…) AND bucket = ?
--         • custom_method_mappings        WHERE user_id IN (…) AND bucket_id = ?
--         • zero_based_transaction_mappings WHERE user_id IN (…) AND category_id = ?
--
--  4. coach_subscriptions.billing_customer_ref — looked up on EVERY Paddle
--     `subscription.created` webhook for coaches (app/api/webhooks/paddle), but
--     the table only had idx_coach_subs_status. The consumer `subscriptions`
--     table already has the equivalent idx_subscriptions_billing_c; mirror it.
--
-- All additive + idempotent (CREATE INDEX IF NOT EXISTS).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0111_mapping_and_coachsub_indexes.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0111_mapping_and_coachsub_indexes.sql

CREATE INDEX IF NOT EXISTS idx_5320_mappings_user_bucket
  ON fifty_thirty_twenty_mappings(user_id, bucket);

CREATE INDEX IF NOT EXISTS idx_custom_mappings_user_bucket
  ON custom_method_mappings(user_id, bucket_id);

CREATE INDEX IF NOT EXISTS idx_zb_mappings_user_category
  ON zero_based_transaction_mappings(user_id, category_id);

CREATE INDEX IF NOT EXISTS idx_coach_subs_billing_c
  ON coach_subscriptions(billing_customer_ref)
  WHERE billing_customer_ref IS NOT NULL;
