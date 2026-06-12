-- Migration 0099 — bucket → goal/debt links (envelope + zero-based).
-- Apply to: compound-core
--
-- A user links an envelope or zero-based category to a MANUAL goal or debt;
-- mapping a posted transaction into the linked bucket auto-applies it to the
-- target (debt_payments / savings_goal_contributions row + balance update),
-- reusing the merchant transaction_links amount math (full/fixed/principal).
-- Unlike merchant links, bucket applies are REVERSED when the transaction is
-- remapped away from the bucket.
--
-- Account-linked targets (account_id NOT NULL) are never linkable — their
-- balance is derived live; applying ledger rows would double-count (same
-- guard as transaction_links).
--
-- One ACTIVE link per (owner, method, bucket); replacing a link deactivates
-- the prior row (active=0 soft-delete, same as transaction_links). Archiving
-- a linked bucket deactivates its link; restores do NOT reactivate.
--
-- applied_via discriminator: debt_payments / savings_goal_contributions rows
-- share the source_transaction_id UNIQUE indexes with the merchant-link
-- system (migration 0057). NULL = manual or merchant-link row,
-- 'bucket_link' = written by this feature. Reversal deletes ONLY
-- applied_via='bucket_link' rows — a merchant-link's apply must never be
-- reversed by a bucket remap.
--
-- Behavioral contract: specs/budget-methods.md §Bucket → goal/debt links.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0099_bucket_target_links.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0099_bucket_target_links.sql

CREATE TABLE IF NOT EXISTS method_bucket_target_links (
  id                 TEXT PRIMARY KEY,
  -- Budget OWNER id (Gap 2) — buckets + mapping rows persist under the owner.
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method             TEXT NOT NULL
                       CHECK (method IN ('envelope','zero_based')),
  -- envelope_buckets.id | zero_based_categories.id — app-enforced.
  bucket_id          TEXT NOT NULL,
  target_kind        TEXT NOT NULL
                       CHECK (target_kind IN ('debt','goal')),
  -- debts.id / goals.id — app-enforced (apply tolerates a deleted target by
  -- deactivating the link, never failing the mapping write).
  target_id          TEXT NOT NULL,
  -- Same modes as transaction_links: full txn amount, user-pinned fixed
  -- amount, or (debt only) APR principal split.
  apply_mode         TEXT NOT NULL DEFAULT 'full'
                       CHECK (apply_mode IN ('full','fixed','principal')),
  fixed_amount_cents INTEGER,
  active             INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One active target per bucket.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bucket_target_link_active
  ON method_bucket_target_links (user_id, method, bucket_id) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_bucket_target_link_target
  ON method_bucket_target_links (target_kind, target_id);

-- Discriminator for ledger rows this feature writes (see header).
ALTER TABLE debt_payments              ADD COLUMN applied_via TEXT;
ALTER TABLE savings_goal_contributions ADD COLUMN applied_via TEXT;
