-- Migration 0105 — per-user merchant auto-categorization overrides.
-- Apply to: compound-core
--
-- Some merchants ("everything stores" — Amazon, eBay, Etsy, Walmart, Target)
-- sell across so many categories that no single envelope / zero-based category
-- / 50-30-20 bucket / custom bucket is correct for the merchant as a whole, so
-- auto-mapping (the Workers-AI guess AND a learned merchant rule) is always
-- wrong: each order has to be judged on its own. Those merchants are EXCLUDED
-- from budget-method auto-mapping by default (lib/merchants/variable-spend.ts
-- isMultiCategoryRetailer) and always land in the manual review queue.
--
-- This table makes that list USER-CONFIGURABLE on top of the hardcoded
-- defaults:
--   • mode='abstain' — the user added this merchant to never-auto-map
--     (whether or not it is a default).
--   • mode='auto'    — the user removed a DEFAULT everything-store from the
--     abstain list (they want it auto-mapped again).
--
-- The effective "never auto-map" set for an owner is:
--   (hardcoded defaults  ∪  rows where mode='abstain')
--                        −  rows where mode='auto'
-- resolved against the NORMALIZED merchant key (lib/merchants/normalize).
--
-- Method-agnostic on purpose: an abstain decision is about the MERCHANT, not a
-- single budget method, so there is no `method` column — it applies to every
-- mapping-based method the owner uses.
--
-- Scope is the BUDGET OWNER's user_id (Gap 2): mapping rows + the spend
-- aggregations are owner-scoped, so overrides are too — no household_id column.
--
-- Behavioral contract: specs/budget-methods.md §Mapping rules → Merchant
-- auto-map overrides.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0105_merchant_automap_overrides.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0105_merchant_automap_overrides.sql

CREATE TABLE IF NOT EXISTS merchant_automap_overrides (
  id                  TEXT PRIMARY KEY,
  -- Budget OWNER id (not the acting household partner).
  user_id             TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- normalizeMerchant() key — the match key against transaction merchants.
  merchant_normalized TEXT NOT NULL,
  -- Raw merchant label as seen when the override was created (display only).
  merchant_label      TEXT NOT NULL,
  mode                TEXT NOT NULL CHECK (mode IN ('abstain','auto')),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One override per merchant key per owner (last-write-wins on upsert).
CREATE UNIQUE INDEX IF NOT EXISTS idx_mao_owner_merchant
  ON merchant_automap_overrides (user_id, merchant_normalized);
-- Apply-time loader: all of one owner's overrides.
CREATE INDEX IF NOT EXISTS idx_mao_owner
  ON merchant_automap_overrides (user_id);
