-- Migration 0072 — record pending cancellations (cancel-at-period-end).
-- Apply to: compound-core
--
-- Stripe's Customer Portal "Cancel" defaults to cancel-at-period-end: the
-- subscription stays `active` (status is unchanged) and Stripe fires
-- customer.subscription.updated with cancel_at_period_end=true +
-- cancel_at=<period end>. Previously we stored neither, so a cancelled-but-
-- still-active sub was indistinguishable from a healthy renewing one — the
-- billing UI even showed "Renews <date>" after the customer had cancelled,
-- and we had no churn signal until the final deletion event at period end.
--
-- These columns capture the pending-cancel intent on BOTH the consumer
-- `subscriptions` table and the parallel coach `coach_subscriptions` table.
-- `cancel_at` is the timestamp the subscription will actually end (mirrors
-- current_period_ends_at in the common case, but stored separately because
-- Stripe allows a custom cancel_at).
ALTER TABLE subscriptions       ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions       ADD COLUMN cancel_at            TEXT;
ALTER TABLE coach_subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
ALTER TABLE coach_subscriptions ADD COLUMN cancel_at            TEXT;
