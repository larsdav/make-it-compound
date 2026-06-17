-- Migration 0104 — rename provider-specific billing ref columns to neutral names.
-- Apply to: compound-core
--
-- The `subscriptions` / `coach_subscriptions` ref columns were named
-- `stripe_customer_id` / `stripe_subscription_id` from the Stripe era. Stripe
-- was removed 2026-06-16 (Paddle is the sole provider, behind the
-- BillingProvider abstraction whose interface already uses neutral
-- `customerRef` / `subscriptionRef`). These columns hold OPAQUE provider refs
-- (now Paddle ids), so the Stripe name is a misleading leak — rename to
-- `billing_customer_ref` / `billing_subscription_ref` so a future provider
-- change needs no further column churn.
--
-- SQLite `ALTER TABLE ... RENAME COLUMN` preserves data and the column-level
-- UNIQUE constraint (on the subscription-ref columns). The customer-ref index
-- keeps working under the rename but retains its old name, so we drop + recreate
-- it with the neutral name.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0104_billing_ref_columns_rename.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0104_billing_ref_columns_rename.sql

-- consumer subscriptions
ALTER TABLE subscriptions RENAME COLUMN stripe_customer_id     TO billing_customer_ref;
ALTER TABLE subscriptions RENAME COLUMN stripe_subscription_id TO billing_subscription_ref;

DROP INDEX IF EXISTS idx_subscriptions_stripe_c;
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_c ON subscriptions(billing_customer_ref);

-- coach subscriptions
ALTER TABLE coach_subscriptions RENAME COLUMN stripe_customer_id     TO billing_customer_ref;
ALTER TABLE coach_subscriptions RENAME COLUMN stripe_subscription_id TO billing_subscription_ref;
