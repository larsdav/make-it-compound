-- Migration 0097 — merchant→bucket mapping rules for budget methods.
-- Apply to: compound-core
--
-- The four mapping-based methods (envelope, zero_based, fifty_thirty_twenty,
-- custom) learn a merchant rule implicitly on every MANUAL transaction
-- assignment (last-write-wins per merchant key). Rules are applied BEFORE the
-- lazy Workers-AI pass and write mapping rows with source='rule' — recurring
-- merchants never need re-assignment and never cost an AI call after the
-- first month.
--
-- Matching mirrors category_rules / transaction_links: entity_id (Plaid
-- Enrich, preferred) then normalized merchant pattern; payment-network wires
-- (Venmo/Zelle/…) bind to the exact amount, ordinary merchants are
-- merchant-wide (amount_cents NULL).
--
-- Scope is the BUDGET OWNER's user_id (Gap 2): mapping rows already persist
-- under the owner, so rules do too — no household_id column needed.
--
-- target_id is the method's own assignment target — envelope_buckets.id,
-- zero_based_categories.id, custom bucket id (validated against the client's
-- template_snapshot), or the static 50/30/20 key 'needs'|'wants'|'savings'.
-- Cross-table reference, app-enforced (the targets live in per-method
-- tables). A rule whose target is soft-deleted/archived is a NON-match at
-- apply time (falls through to AI) — never auto-deleted, never auto-healed.
--
-- Behavioral contract: specs/budget-methods.md §Mapping rules.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0097_method_mapping_rules.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0097_method_mapping_rules.sql

CREATE TABLE IF NOT EXISTS method_mapping_rules (
  id                     TEXT PRIMARY KEY,
  -- Budget OWNER id (not the acting household partner).
  user_id                TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method                 TEXT NOT NULL
                           CHECK (method IN ('envelope','zero_based','fifty_thirty_twenty','custom')),
  -- Raw merchant as seen on the learned-from transaction (display/debug only).
  pattern                TEXT NOT NULL,
  -- normalizeMerchant() key; the pattern-path match key.
  pattern_normalized     TEXT,
  -- Exact-amount binding for payment-network wires; NULL = any amount.
  amount_cents           INTEGER,
  -- Plaid Enrich entity (preferred match key; survives description jitter).
  entity_id              TEXT,
  counterparty_entity_id TEXT,
  -- The assignment target (see header). App-enforced cross-table reference.
  target_id              TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One rule per merchant key per (owner, method) — same dual-key shape as
-- category_rules (entity-keyed rows vs pattern-keyed rows are disjoint).
CREATE UNIQUE INDEX IF NOT EXISTS idx_mmr_owner_method_entity
  ON method_mapping_rules (user_id, method, entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mmr_owner_method_pattern
  ON method_mapping_rules (user_id, method, pattern_normalized, COALESCE(amount_cents, -1))
  WHERE entity_id IS NULL;
-- Apply-time loader: all of one owner's rules for one method.
CREATE INDEX IF NOT EXISTS idx_mmr_owner_method
  ON method_mapping_rules (user_id, method);
