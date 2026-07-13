-- Apply to: compound-core
-- Referral deferred rewards (2026-07-13): persist each side's discount
-- outcome on the referral row itself (previously only in audit metadata) so
-- the Paddle webhook can DEFER-and-re-apply a referrer reward that couldn't
-- attach at grant time (no_paid_sub: referrer still trialing/lapsed;
-- existing_discount: their single Paddle discount slot was occupied).
-- Outcomes: applied | no_paid_sub | existing_discount | provider_error |
-- deferred_claiming (transient claim marker). NULL = pre-migration row
-- (reason unknown — never auto-retried).

ALTER TABLE referrals ADD COLUMN referee_discount_outcome TEXT;
ALTER TABLE referrals ADD COLUMN referrer_discount_outcome TEXT;

ALTER TABLE coach_referrals ADD COLUMN referee_discount_outcome TEXT;
ALTER TABLE coach_referrals ADD COLUMN referrer_discount_outcome TEXT;

-- Deferred-reward lookup: rewarded rows whose referrer side is still owed.
CREATE INDEX IF NOT EXISTS idx_referrals_referrer_deferred
  ON referrals (referrer_user_id, rewarded_at)
  WHERE status = 'rewarded' AND referrer_discount_applied = 0;

CREATE INDEX IF NOT EXISTS idx_coach_referrals_referrer_deferred
  ON coach_referrals (referrer_user_id, rewarded_at)
  WHERE status = 'rewarded' AND referrer_discount_applied = 0;
