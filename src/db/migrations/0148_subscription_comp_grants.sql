-- Migration 0148 — comp (complimentary) subscription grants.
-- Apply to: compound-core
--
-- Makes a hand-made "free forever" account a FIRST-CLASS, self-describing
-- state instead of an unexplained refless row.
--
-- Background: two prod accounts were comped by hand-editing `subscriptions`
-- to plan='legacy_free' / status='active' / plan_tier='plus' with both
-- billing refs NULL (the app-store review tester 2026-07-07, and a founder
-- household member 2026-07-24). That WORKS — gateForApp allows an active
-- row, isGrantingPlus grants Plus, and the Paddle webhook can never
-- correlate it because every lookup keys off billing_customer_ref /
-- billing_subscription_ref — but it is indistinguishable from a real
-- customer, has no audit trail, and directly contradicts the documented
-- "the Paddle webhook is the SOLE writer of subscriptions" contract, so any
-- future reader has good reason to "clean it up".
--
-- These three columns don't change how ANY existing reader behaves — the row
-- still reads active/legacy_free/plus, so every gate, tier, cron and reaper
-- path keeps working untouched. They exist to make the row explain itself:
--
--   comp_reason     — why (free text, NOT NULL on a comp row = the flag)
--   comp_granted_by — which admin user id granted it
--   comp_granted_at — when
--
-- `comp_reason IS NOT NULL` is the canonical "this is a comp row" predicate
-- (lib/billing/comp.ts:isCompRow). Comp is ALWAYS Plus — there is no
-- comp_tier column; plan_tier carries it and grantComp pins it to 'plus'.
--
-- Deliberately NOT added: comp_expires_at. An expiry column that nothing
-- sweeps is worse than no column at all (it reads as enforced when it
-- isn't). Comps are lifetime until revoked; if time-boxing is ever needed,
-- add the column AND the sweep in the same change — the daily entitlement
-- reaper (lib/billing/entitlement-reaper.ts) is the natural home.
--
-- Additive only: three nullable columns, no CHECK constraint touched, so no
-- table rebuild. 'legacy_free' is already a legal `plan` value.

ALTER TABLE subscriptions ADD COLUMN comp_reason     TEXT;
ALTER TABLE subscriptions ADD COLUMN comp_granted_by TEXT;
ALTER TABLE subscriptions ADD COLUMN comp_granted_at TEXT;

-- Partial index: every comp read is "list the comp rows" (admin dashboard
-- count + the /admin/subscriptions badge), never a scan by reason value.
CREATE INDEX IF NOT EXISTS idx_subscriptions_comp
  ON subscriptions(comp_granted_at)
  WHERE comp_reason IS NOT NULL;

-- Backfill the two existing hand-made comp rows so no un-flagged comp is
-- left in prod. Both are matched on the exact shape they were created with
-- (refless + legacy_free + active), so this is a no-op on any other row and
-- on any environment where those users don't exist.
UPDATE subscriptions
   SET comp_reason     = 'App-store review tester account (backfilled 2026-07-24)',
       comp_granted_at = COALESCE(comp_granted_at, created_at)
 WHERE user_id = 'b34b8975-5e34-405f-bae9-0bfefd804554'
   AND plan   = 'legacy_free'
   AND status = 'active'
   AND billing_subscription_ref IS NULL
   AND comp_reason IS NULL;

UPDATE subscriptions
   SET comp_reason     = 'Founder household member (backfilled 2026-07-24)',
       comp_granted_at = COALESCE(comp_granted_at, updated_at)
 WHERE user_id = 'a34ef129-8614-421b-85bc-3f0dffe8ce7c'
   AND plan   = 'legacy_free'
   AND status = 'active'
   AND billing_subscription_ref IS NULL
   AND comp_reason IS NULL;
