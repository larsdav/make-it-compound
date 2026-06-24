-- Migration 0108 — profiles.billing_customer_ref (trial-flow correlation anchor).
-- Apply to: compound-core
--
-- The consumer trial moved from a LOCAL card-free trial (bootstrapped into a
-- `subscriptions` row at first auth) to a Paddle-managed CARD-REQUIRED trial
-- (card taken at checkout, not charged until the 14-day trial ends, then
-- auto-charged). A brand-new user therefore has NO `subscriptions` row until
-- their first Paddle subscription.created webhook lands.
--
-- The webhook correlates a Paddle event back to a local user via
-- `subscriptions.billing_customer_ref` — but that row doesn't exist yet for the
-- first checkout, and Paddle does NOT reliably copy a checkout's transaction
-- custom_data onto the subscription, so metadata correlation isn't guaranteed.
-- We therefore stamp the Paddle customer ref on the PROFILES row (which always
-- exists) at checkout time, and the webhook falls back to a profiles lookup
-- when no subscriptions row matches. Additive column — no CHECK rebuild, safe
-- on the live billing data.
--
-- Behavioral contract: specs/subscriptions-and-billing.md §Trial (card-required).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0108_profiles_billing_customer_ref.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0108_profiles_billing_customer_ref.sql

ALTER TABLE profiles ADD COLUMN billing_customer_ref TEXT;

CREATE INDEX IF NOT EXISTS idx_profiles_billing_customer_ref
  ON profiles (billing_customer_ref)
  WHERE billing_customer_ref IS NOT NULL;
