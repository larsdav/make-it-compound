-- Apply to: compound-core
-- HISTORICAL NO-OP — kept because it is recorded in schema_migrations (do NOT
-- delete). The UPDATE below matches ZERO rows and has no effect; it is retained
-- only as an honest record of what ran.
--
-- Why it's a no-op: this file was written believing migration 0107 "added
-- plan_tier but left existing rows NULL," so it grandfathered them here. That
-- premise is wrong. 0107 adds plan_tier as `NOT NULL DEFAULT 'base'` AND then
-- runs an UNCONDITIONAL `UPDATE subscriptions SET plan_tier = 'plus'` — so by
-- the time 0109 runs, the column cannot be NULL and every existing row is
-- already 'plus'. `WHERE plan_tier IS NULL` therefore selects nothing.
--
-- The intended SCOPE also differs from what actually happened: 0107
-- grandfathered EVERY row (including cancelled/past_due/paused), whereas this
-- file only targeted active/trialing. Neither has live impact — a reactivating
-- base subscriber is re-stamped from the Paddle price by classifyPaddlePrice in
-- the webhook (the single writer of subscriptions), and a cancelled row's stale
-- 'plus' grants no tier. The authoritative plan_tier backfill semantics live in
-- specs/subscriptions-and-billing.md §Plan tiers.
UPDATE subscriptions
SET plan_tier = 'plus'
WHERE plan_tier IS NULL
  AND status IN ('active', 'trialing');
