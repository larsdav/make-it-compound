-- Migration 0127 — coach-refers-coach referral loop (B2B twin of 0122).
-- Apply to: compound-core
--
-- Give-a-month-get-a-month for Compound for Coaches: when a coach referred by
-- another coach starts a PAID coach subscription (never at trial start —
-- mirrors the consumer program's D2 decision), BOTH coaches get one free
-- month via a one-time 100% Paddle discount on the next billing period
-- (coach plans are monthly-only, lib/coach/plans.ts). Cap: 12 reward-months
-- per referring coach per rolling year (lib/coach/referrals.COACH_REFERRAL_ANNUAL_CAP).
--
-- DESIGN: a PARALLEL table, not a `kind` discriminator on `referrals`.
-- The schema already splits consumer/coach billing into parallel tables
-- (`subscriptions` vs `coach_subscriptions`) and this follows that precedent.
-- Concretely, a discriminator would (a) let `referrals`' UNIQUE(referee_user_id)
-- silently swallow a legitimate coach referral for anyone consumer-referred in
-- the past, and (b) require retro-fitting `kind` filters into every deployed
-- consumer query (the webhook's consumer grant arm would otherwise claim a
-- pending COACH row when the person's CONSUMER sub turns active). Parallel
-- tables keep both programs' queries disjoint by construction.
--
-- `referral_codes` (0122) is REUSED — one shareable code per user regardless
-- of audience; the landing route decides the destination (/r/<code> → /signup,
-- /r/coach/<code> → /coaches/apply) and the CONVERSION decides the program.
--
-- coach_referrals: one row per referred COACH ever (UNIQUE referee_user_id).
-- Status lifecycle, all stamped never deleted:
--   pending  — stamped at the referee's coach APPLICATION submission (fresh
--              coach_profiles insert only; self-referrals, non-coach referrer
--              codes, and existing coaches/applicants never create a row)
--   rewarded — the referred coach's sub turned paid active; discounts applied
--              where possible (referee side needs their live coach sub;
--              referrer side needs an active coach sub at grant time — both
--              recorded in *_discount_applied for support visibility)
--   capped   — referrer was at the annual cap; no discounts, row kept for audit
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0127_coach_referrals.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0127_coach_referrals.sql

CREATE TABLE IF NOT EXISTS coach_referrals (
  id                        TEXT PRIMARY KEY,
  referrer_user_id          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  referee_user_id           TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  code                      TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending','rewarded','capped')),
  referee_discount_applied  INTEGER NOT NULL DEFAULT 0,
  referrer_discount_applied INTEGER NOT NULL DEFAULT 0,
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  rewarded_at               TEXT
);

CREATE INDEX IF NOT EXISTS idx_coach_referrals_referrer
  ON coach_referrals(referrer_user_id, status, rewarded_at);
