-- Migration 0024 — entity-keyed categorization (Plaid Enrich foundation).
--
-- Today: rules + cache key on `pattern_normalized` (a string we derive
-- ourselves via lib/merchants/normalize.ts regex stack). Plaid jitter
-- ("AMZN MKTP US*1A2B3" vs "*9X8Y7") sometimes still slips through;
-- pass-through merchants (Venmo, Zelle) require the awkward amount-bound
-- workaround in migration 0019.
--
-- Plaid Enrich returns a stable `entity_id` per merchant (and per
-- counterparty for pass-throughs). That ID is Plaid's own — they
-- maintain it across description jitter, currency differences, and
-- presentation layer. Using it as the rule/cache key removes the
-- normalize-and-pray approach for any merchant we've enriched.
--
-- Strategy: ADDITIVE columns. Existing string-keyed rules keep working
-- as a fallback. New rules write entity_id when available; old rules
-- match via the existing pattern_normalized + amount_cents path. The
-- app prefers entity_id when both exist.
--
-- Apply to compound-cache + compound-core + compound-ledger:
--   npx wrangler d1 execute compound-cache  --remote --file=src/db/migrations/0024_entity_id_categorization.sql
--   npx wrangler d1 execute compound-core   --remote --file=src/db/migrations/0024_entity_id_categorization.sql
--   npx wrangler d1 execute compound-ledger --remote --file=src/db/migrations/0024_entity_id_categorization.sql
-- AND the dev variants of each.
--
-- The CREATE INDEX IF NOT EXISTS + ALTER TABLE … ADD COLUMN statements
-- are split across DBs by table — each statement is a no-op on the
-- wrong DB because the table doesn't exist there. SQLite errors silently
-- skip via the IF NOT EXISTS / IF EXISTS guards where present; ALTER
-- TABLE has no IF NOT EXISTS for columns, but re-running this migration
-- on a DB that has it applied will simply error out on the duplicate
-- column — which is fine, applies are one-shot.

-- ── compound-cache: merchant_intelligence ──────────────────────────────
-- Capture Plaid Enrich's stable entity ids alongside the existing
-- name/logo fields. entity_id is the canonical merchant identity;
-- counterparty_entity_id is the actual recipient when the merchant is a
-- payment app (Venmo "merchant" = Venmo, counterparty = the daycare).
ALTER TABLE merchant_intelligence ADD COLUMN entity_id              TEXT;
ALTER TABLE merchant_intelligence ADD COLUMN counterparty_entity_id TEXT;

-- Index drives the entity-keyed rule lookup at sync time + the
-- backfill that propagates entity_id onto category_rules.
CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_entity
  ON merchant_intelligence(entity_id) WHERE entity_id IS NOT NULL;

-- ── compound-core: category_rules ──────────────────────────────────────
-- Two new optional columns. NULL on every existing row (back-compat). When
-- both entity_id and counterparty_entity_id are set the rule is
-- "specific" (Venmo + Daycare → Childcare); entity_id alone is "broad"
-- (Netflix entity → Streaming). pattern_normalized + amount_cents stay
-- as the legacy fallback path.
ALTER TABLE category_rules ADD COLUMN entity_id              TEXT;
ALTER TABLE category_rules ADD COLUMN counterparty_entity_id TEXT;

-- Composite index for the entity-keyed lookup. Scope first (matches
-- the existing read filter), then the two entity columns. COALESCE on
-- counterparty_entity_id keeps NULL-counterparty rules indexable in the
-- same B-tree.
CREATE INDEX IF NOT EXISTS idx_category_rules_scope_entity
  ON category_rules (COALESCE(household_id, user_id), entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;

-- Uniqueness for entity-keyed rules. One rule per (scope, entity,
-- counterparty) tuple — same shape as the legacy
-- idx_category_rules_scope_pattern_amount, just keyed differently.
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_entity_unique
  ON category_rules (COALESCE(household_id, user_id), entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;

-- ── compound-ledger: transactions ──────────────────────────────────────
-- Persist the merchant entity id on the row so the categorization path
-- doesn't have to re-hash the description on every read, and so
-- back-apply queries can use an indexed equality match instead of a
-- LIKE scan on UPPER(merchant_name).
ALTER TABLE transactions ADD COLUMN merchant_entity_id      TEXT;
ALTER TABLE transactions ADD COLUMN counterparty_entity_id  TEXT;

-- Composite index for back-apply: "all of this user's transactions with
-- THIS entity_id". Replaces the LIKE-on-uppercased-merchant scan.
CREATE INDEX IF NOT EXISTS idx_transactions_user_entity
  ON transactions(user_id, merchant_entity_id)
  WHERE merchant_entity_id IS NOT NULL;
