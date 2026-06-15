-- Migration 0103 — subscription entitlement-loss stamp (Plaid reaper backstop).
-- Apply to: compound-core
--
-- `entitlement_lost_at` marks WHEN a consumer subscription first entered a
-- non-app-granting state (cancelled / past_due / paused). It is SET ONCE on
-- the transition into a non-granting state (the Stripe webhook writers use
-- COALESCE so repeated `customer.subscription.updated` dunning events don't
-- reset the clock) and CLEARED on recovery to active/trialing.
--
-- The entitlement reaper (POST /api/jobs/reap-entitlements, daily) reads this
-- to time Plaid /item/remove revocation after a per-status grace window, so we
-- stop paying Plaid per-account for users who can no longer reach the app.
-- The fast path (customer.subscription.deleted → revokeAllUserPlaidItems) is
-- unchanged; this column is the backstop for past_due/unpaid/paused that may
-- never reach `deleted`, and for missed-webhook cancellations.
--
-- Trial-expired bootstrapped trials never hit a webhook, so their stamp stays
-- NULL; the reaper derives their lapse from the precise trial_ends_at instead.
--
-- Behavioral contract: specs/subscriptions-and-billing.md §Entitlement reaper
-- + specs/plaid-integration.md §Revocation.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0103_subscription_entitlement_lost_at.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0103_subscription_entitlement_lost_at.sql

ALTER TABLE subscriptions ADD COLUMN entitlement_lost_at TEXT;

-- One-time backfill. Terminal rows get their known precise timestamp;
-- past_due/paused get a best-effort updated_at (never re-bumped after this,
-- because the webhook writers COALESCE on the existing value).
UPDATE subscriptions
   SET entitlement_lost_at = cancelled_at
 WHERE status = 'cancelled' AND cancelled_at IS NOT NULL AND entitlement_lost_at IS NULL;

UPDATE subscriptions
   SET entitlement_lost_at = updated_at
 WHERE status IN ('past_due', 'paused') AND entitlement_lost_at IS NULL;

-- Partial index: the reaper scans only non-granting rows that carry a stamp.
CREATE INDEX IF NOT EXISTS idx_subscriptions_entitlement_lost_at
  ON subscriptions (entitlement_lost_at)
  WHERE entitlement_lost_at IS NOT NULL;
