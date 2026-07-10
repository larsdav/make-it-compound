-- Apply to: compound-core
-- 0129: achievement/badge ledger (engagement P1 — the Progress surface).
--
-- One row per badge a user has earned, append-only, granted claim-first via
-- INSERT OR IGNORE (same idempotency family as the referrals ledger).
-- Badge definitions (key, title, copy, emoji) live in code —
-- lib/achievements/badges.ts — NOT in a table: the catalog is small, ships
-- with the app, and a definition tweak must not require a migration. The
-- ledger only records WHICH badge a user earned and WHEN, plus a frozen
-- `meta` JSON snapshot of the numbers that earned it (e.g. streak length)
-- so later recomputation drift can never un-earn or re-date a badge.
--
-- Badges are derived from data both household members can see (health
-- scores, shared goals/debts, net-worth snapshots), so — like the weekly
-- health score — both members of a household may earn the same badge from
-- the same underlying event. The ledger row is still per-user.
--
-- Deleted with the account (data-lifecycle cascade); never purged by age.

CREATE TABLE IF NOT EXISTS user_achievements (
  user_id   TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,                  -- lib/achievements/badges.ts key
  earned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  meta      TEXT,                           -- JSON: context frozen at earn time
  PRIMARY KEY (user_id, badge_key)
);

CREATE INDEX IF NOT EXISTS idx_user_achievements_user
  ON user_achievements(user_id, earned_at DESC);
