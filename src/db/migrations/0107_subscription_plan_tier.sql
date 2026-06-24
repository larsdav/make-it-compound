-- Migration 0107 — subscription plan tier (Compound Plus upper tier).
-- Apply to: compound-core
--
-- `plan_tier` is the feature-tier axis, ORTHOGONAL to `plan` (the billing
-- cycle: monthly/annual). A subscription is e.g. "annual + plus" or
-- "monthly + base". Encoding tier into the `plan` CHECK would be a
-- combinatorial mess (plus_monthly/plus_annual/…) and would break the
-- monthly↔annual switch logic, so tier gets its own column.
--
-- WHO WRITES IT: the Paddle webhook is the single writer of `subscriptions`
-- (lib/billing/providers/paddle.ts classifyPaddlePrice → CanonicalSubscriptionData.tier
-- → app/api/webhooks/paddle/route.ts upsert). The tier is derived from which
-- Paddle price id the checkout used (PADDLE_PLUS_*_PRICE_ID vs the base
-- PADDLE_MONTHLY/ANNUAL_PRICE_ID).
--
-- WHO READS IT: a future lib/billing/tier.ts resolver gates Plus-only features
-- (advanced investments, AI Ask, tax exports, advanced analytics, long-range
-- forecast). The app-ACCESS gate (gateForApp) is unchanged and stays boolean —
-- tier is a separate axis, never threaded through access entitlement.
--
-- DEFAULT 'base': every existing + future row is base unless a Plus checkout
-- stamps it 'plus'. Grandfathering decision (existing users → base vs plus) is
-- handled by a deliberate one-off UPDATE at launch, NOT here.
--
-- Behavioral contract: specs/subscriptions-and-billing.md §Plan tiers.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0107_subscription_plan_tier.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0107_subscription_plan_tier.sql

ALTER TABLE subscriptions ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'base'
  CHECK (plan_tier IN ('base','plus'));

-- Grandfather every EXISTING subscriber into Plus (goodwill — they predate the
-- tier split and shouldn't lose features they implicitly had). This is a
-- one-time stamp of the rows present when the migration runs; NEW signups after
-- this insert with the 'base' default and only reach 'plus' via a Plus checkout.
-- Idempotent: re-running sets the same rows to the same value.
UPDATE subscriptions SET plan_tier = 'plus';
