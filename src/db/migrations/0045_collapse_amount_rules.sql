-- Migration 0045 — collapse per-amount category_rules for non-payment-network merchants.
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

BEGIN TRANSACTION;

-- Step 1: pick the surviving row per (scope, pattern_normalized) group.
-- Tie-break: latest created_at wins.
CREATE TEMP TABLE _rule_survivors AS
SELECT id
FROM category_rules cr
WHERE cr.pattern_normalized IS NOT NULL
  AND cr.pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
  AND cr.entity_id IS NULL
  AND cr.created_at = (
    SELECT MAX(cr2.created_at)
    FROM category_rules cr2
    WHERE cr2.pattern_normalized = cr.pattern_normalized
      AND COALESCE(cr2.household_id, cr2.user_id) = COALESCE(cr.household_id, cr.user_id)
      AND cr2.entity_id IS NULL
  )
  -- If two rows share the max created_at (ms-collision), keep the one
  -- with the lexicographically smallest id so the survivor is deterministic.
  AND cr.id = (
    SELECT MIN(cr3.id)
    FROM category_rules cr3
    WHERE cr3.pattern_normalized = cr.pattern_normalized
      AND COALESCE(cr3.household_id, cr3.user_id) = COALESCE(cr.household_id, cr.user_id)
      AND cr3.entity_id IS NULL
      AND cr3.created_at = cr.created_at
  );

-- Step 2: delete all losers within the eligible scope.
DELETE FROM category_rules
WHERE pattern_normalized IS NOT NULL
  AND pattern_normalized NOT IN ('VENMO','ZELLE','CASH APP','PAYPAL','APPLE CASH')
  AND entity_id IS NULL
  AND id NOT IN (SELECT id FROM _rule_survivors);

-- Step 3: null out amount_cents on the survivors so they're merchant-wide.
UPDATE category_rules
SET amount_cents = NULL
WHERE id IN (SELECT id FROM _rule_survivors)
  AND amount_cents IS NOT NULL;

DROP TABLE _rule_survivors;

COMMIT;
