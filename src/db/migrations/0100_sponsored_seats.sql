-- Migration 0100 — coach-sponsored client seats.
-- Apply to: compound-core
--
-- 2026-06-12 repricing: coach plans ($79/$159/$299) include an allotment of
-- sponsored client seats (10/30/60 — lib/coach/plans.ts). A sponsored seat
-- covers a connected client's consumer subscription: while a sponsorship is
-- active AND the sponsoring coach's coach_subscriptions row is
-- active/trialing, the client passes the /app/* gate without their own
-- consumer subscription (a third coverage source alongside the coach bundle
-- and the household bundle — see gateForApp).
--
-- Lives in compound-core because the middleware gate reads it on every
-- cache-miss; coach↔client INTERACTION tables stay in compound-sessions.
--
-- Lifecycle (status):
--   active  — covering the client now (subject to the coach sub being live).
--   revoked — coach turned it off; client got a 14-day grace via ended_at.
--   lapsed  — coach subscription ended/canceled; same grace handling.
-- One ACTIVE sponsorship per client (partial unique index) — a client can't
-- be double-covered; historical rows are kept for support/billing audit.
--
-- Behavioral contract: specs/subscriptions-and-billing.md §Sponsored seats.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0100_sponsored_seats.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0100_sponsored_seats.sql

CREATE TABLE IF NOT EXISTS sponsored_seats (
  id              TEXT PRIMARY KEY,
  coach_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_user_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','revoked','lapsed')),
  started_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- Set when status leaves 'active'. The client keeps app access until
  -- ended_at + the 14-day grace window (enforced in gateForApp inputs).
  ended_at        TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One live sponsorship per client.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsored_seats_client_active
  ON sponsored_seats(client_user_id)
  WHERE status = 'active';

-- Seat counting per coach (plan allotment + Stripe quantity sync).
CREATE INDEX IF NOT EXISTS idx_sponsored_seats_coach_active
  ON sponsored_seats(coach_id)
  WHERE status = 'active';
