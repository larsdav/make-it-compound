-- Migration 0122 — referral program (growth plan WS-9; D2 decided 2026-07-07).
-- Apply to: compound-core
--
-- Give-a-month-get-a-month: when a referred signup makes their FIRST PAID
-- charge (never at trial start), BOTH sides get one free billing cycle via a
-- one-time Paddle discount (an annual subscriber's side is a prorated
-- 1/12-of-annual discount on their next renewal). Cap: 12 reward-months per
-- referrer per rolling year (lib/referrals.REFERRAL_ANNUAL_CAP).
--
-- referral_codes: one shareable code per user (/r/<code> → signup).
-- referrals: one row per REFEREE ever (UNIQUE referee_user_id — a person can
-- only ever be referred once). Status lifecycle, all stamped never deleted:
--   pending  — stamped at the referee's first profile creation
--   rewarded — first paid charge landed; discounts applied where possible
--              (referee always — they just paid via Paddle; referrer only if
--              they had an active paid Paddle sub at grant time, recorded in
--              referrer_discount_applied for support visibility)
--   capped   — referrer was at the annual cap; no discounts, row kept for audit
-- Self-referrals never create a row (blocked at stamp time).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0122_referrals.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0122_referrals.sql

CREATE TABLE IF NOT EXISTS referral_codes (
  user_id    TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS referrals (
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

CREATE INDEX IF NOT EXISTS idx_referrals_referrer
  ON referrals(referrer_user_id, status, rewarded_at);
