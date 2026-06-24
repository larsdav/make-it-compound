-- Apply to: compound-core
-- Grandfather all existing active subscribers to Plus tier.
-- Migration 0107 added plan_tier but left existing rows NULL; the new tier
-- resolver treats NULL as 'base', which would silently downgrade anyone who
-- had access to Plus-gated features before the paywall launched. Setting
-- them to 'plus' preserves their access. New subscribers are written with
-- the correct tier by the Paddle webhook via classifyPaddlePrice().
UPDATE subscriptions
SET plan_tier = 'plus'
WHERE plan_tier IS NULL
  AND status IN ('active', 'trialing');
