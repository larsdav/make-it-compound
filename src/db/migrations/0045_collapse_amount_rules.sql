-- Migration 0045 — collapse per-amount category_rules for non-payment-network merchants.
-- Apply to: compound-core
--
-- Migration 0019 introduced amount-bound rules to stop a single "Apply to
-- all" on a $325 Venmo charge from re-categorizing every Venmo. That fix
-- correctly protects payment networks (Venmo, Zelle, Cash App, PayPal,
-- Apple Cash) where one merchant string covers rent, daycare, gifts, etc.
--
-- But the same code path also amount-bound retailer rules (Amazon, Walmart,
-- Target, Costco, etc.) — and there it was wrong. Categorizing a $42.13
-- Walmart trip would write a (WALMART, amount=4213) rule, and the next
-- $59 Walmart trip would land another row. Without intervention each user
-- accumulates one rule per (merchant, amount) tuple they ever touch —
-- the table grows unbounded for no real benefit, since a user almost
-- never wants different categories per amount at the same retailer.
--
-- Going forward the application layer keys on isPaymentNetwork() instead
-- of isKnownVariableSpend(), so only payment-network writes get an
-- amount. This migration collapses existing rows to that semantic.
--
-- Rules:
--   • Payment-network patterns (VENMO/ZELLE/CASH APP/PAYPAL/APPLE CASH):
--     leave rows untouched — amount-bound is correct for them.
--   • Everything else: keep ONE merchant-wide row (amount_cents=NULL) per
--     (scope, pattern_normalized). When multiple amount-bound rows
--     existed, prefer the one with the most recent created_at to seed the
--     surviving row's category_id; delete the rest.
--
-- Entity-keyed rules (entity_id IS NOT NULL) are untouched — those are
-- already one row per (scope, entity, counterparty) tuple by the unique
-- index from migration 0024, no collapse needed.
--
-- D1 forbids explicit BEGIN/COMMIT and CREATE TEMP TABLE in user SQL, so
-- this migration uses inline window-function subqueries. Idempotent — re-
-- running converges to the same final state.

-- Step 0: drop pattern-keyed rows whose (scope, pattern) is already covered
-- by an entity-keyed rule with amount=NULL. Without this, step 2 would null
-- the surviving amount and collide with the entity sibling on the unique
-- index `(scope, pattern, COALESCE(amount, -1))`. The entity rule already
-- preempts categorization for that merchant — the pattern row is redundant.
DELETE FROM category_rules
WHERE entity_id IS NULL
  AND pattern_normalized IS NOT NULL
  AND pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
  AND EXISTS (
    SELECT 1 FROM category_rules e
    WHERE e.entity_id IS NOT NULL
      AND e.pattern_normalized = category_rules.pattern_normalized
      AND e.amount_cents IS NULL
      AND COALESCE(e.household_id, e.user_id) = COALESCE(category_rules.household_id, category_rules.user_id)
  );

-- Step 1: delete losers. For each (scope, pattern_normalized) group, keep
-- only the row with the latest created_at (and smallest id on ties).
DELETE FROM category_rules
WHERE pattern_normalized IS NOT NULL
  AND pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
  AND entity_id IS NULL
  AND id NOT IN (
    SELECT id FROM (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY pattern_normalized, COALESCE(household_id, user_id)
               ORDER BY created_at DESC, id ASC
             ) AS rn
      FROM category_rules
      WHERE pattern_normalized IS NOT NULL
        AND pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
        AND entity_id IS NULL
    )
    WHERE rn = 1
  );

-- Step 2: null amount_cents on the surviving merchant-wide rows.
UPDATE category_rules
SET amount_cents = NULL
WHERE pattern_normalized IS NOT NULL
  AND pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
  AND entity_id IS NULL
  AND amount_cents IS NOT NULL;
