-- Apply to: compound-core
--
-- Backfill `entitlement_lost_at` on card-free trials the trial-emails cron
-- flipped to `cancelled` WITHOUT stamping it (the flip predates the stamp,
-- added 2026-07-22 in src/workers/cron/trial-emails.ts).
--
-- Why it matters: the entitlement reaper's candidate pre-filter
-- (lib/billing/entitlement-reaper.ts) only matches rows with a non-NULL
-- `entitlement_lost_at` OR rows still `trialing` past trial_ends_at. A
-- cancelled row with a NULL stamp matches neither branch, so the user's
-- still-connected Plaid items are never revoked and keep billing
-- (~$0.30/account/mo) indefinitely. Found 2026-07-22: four expired card-free
-- trials in prod with live bank Items and no stamp.
--
-- Scope guard: `billing_subscription_ref IS NULL` keeps this off rows Paddle
-- owns — the webhook stamps those itself on the cancelling transition
-- (migration 0103 already backfilled the pre-0103 webhook rows from
-- cancelled_at). trial_ends_at is the true loss moment for a card-free trial;
-- cancelled_at (the cron-flip time) is the fallback for any row missing it.
-- The reaper still re-checks isEntitledToApp per row before revoking, so a
-- user covered by a household/coach/seat bundle (or the founder admin) is
-- never torn down by this backfill.

UPDATE subscriptions
   SET entitlement_lost_at = COALESCE(trial_ends_at, cancelled_at)
 WHERE status = 'cancelled'
   AND billing_subscription_ref IS NULL
   AND entitlement_lost_at IS NULL
   AND COALESCE(trial_ends_at, cancelled_at) IS NOT NULL;
