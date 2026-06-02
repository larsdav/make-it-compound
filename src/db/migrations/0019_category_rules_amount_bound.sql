-- Migration 0019 — amount-bound category rules for pass-through merchants.
-- Apply to: compound-core
--
-- Pass-through merchants (Venmo, Zelle, Cash App, PayPal, Apple Cash,
-- plus retailers like Amazon and Walmart) carry no information about
-- WHAT was purchased — they're just the wire. Categorizing a single
-- $325 weekly daycare Venmo as "Childcare" previously created a rule
-- keyed on `(VENMO)` that then re-categorized every Venmo charge —
-- friend reimbursements, rent splits, gifts — as Childcare too. Wrong.
--
-- This migration adds `amount_cents` so a rule can bind to a specific
-- dollar amount:
--
--   pattern="Venmo Payment", pattern_normalized="VENMO", amount_cents=32500
--      → matches ONLY $325.00 Venmo charges
--
-- NULL amount = "matches any amount" (existing behavior, all current
-- rows stay NULL). The app layer enforces:
--   • Pass-through merchants → rule writes WITH amount_cents (strict)
--   • Non-pass-through merchants → rule writes WITH amount_cents=NULL
--                                  (loose, current behavior)
-- See `isKnownVariableSpend()` in lib/merchants/variable-spend.ts for
-- the canonical pass-through list.

ALTER TABLE category_rules ADD COLUMN amount_cents INTEGER;

-- The old UNIQUE index on (scope, pattern_normalized) is now too narrow:
-- a household can have multiple rules per merchant ($325 → Daycare and
-- $42 → Gifts, both for VENMO). Drop the old index and replace with one
-- that includes amount_cents in the key. COALESCE keeps amount_cents=NULL
-- rows unique (one merchant-wide rule per scope) while allowing many
-- amount-specific rows alongside it.
DROP INDEX IF EXISTS idx_category_rules_scope_pattern;
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_pattern_amount
  ON category_rules (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1));

-- Lookup-friendly index for the read path: sync hits this when scoring
-- each incoming transaction. The leading scope column matches the
-- per-household read filter; the trailing amount column lets the
-- two-pass lookup find an amount-specific row in O(log n).
CREATE INDEX IF NOT EXISTS idx_category_rules_scope_pattern_amount_lookup
  ON category_rules (COALESCE(household_id, user_id), pattern_normalized, amount_cents);
