-- Migration 0061 — category flow_role (compound-core).
-- Apply to: compound-core
--
-- Adds a nullable reporting classification ORTHOGONAL to `kind`. Where `kind`
-- answers "does this count as money in/out/internal?" (and drives every
-- savings-rate / cash-flow / safe-to-spend aggregate via transferExclusionClause),
-- `flow_role` answers "if a user is putting money toward a life goal, which
-- bucket?" for REPORTING + budgeting UX only. NO aggregate reads flow_role —
-- adding a value here can never break a cash-flow calculation (unlike adding a
-- `kind` value, which would have to be enumerated in every exclusion clause).
--
-- Valid values (enforced in the app layer, like `kind`):
--   NULL           — no special role (default; today's behavior for all rows)
--   'saving'       — cash savings transfer (emergency fund, sinking fund)
--   'investing'    — brokerage / retirement contribution
--   'debt_paydown' — extra principal toward a debt (beyond the minimum)
--
-- CONTRACT: any category with flow_role IN ('saving','investing','debt_paydown')
-- that represents an INTERNAL MOVE must ALSO be kind='transfer', or savings-rate
-- double-counts it as spending. See migration 0060 for the exact failure mode.
-- The seed in lib/onboarding/default-categories.ts is fixed in the same change,
-- and a guard test asserts every wealth-building default is kind='transfer'.
--
-- Apply to BOTH compound-core and compound-core-dev, then audit parity with
--   SELECT sql FROM sqlite_master WHERE type='table' AND name='categories';
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0061_category_flow_role.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0061_category_flow_role.sql

ALTER TABLE categories ADD COLUMN flow_role TEXT;

-- Backfill the existing default transfer-semantic rows so the wealth-building
-- rollup shows historical saving/investing immediately. Scoped to kind='transfer'
-- so a mislabeled expense row is never tagged. "Investment Transfer" is evaluated
-- last so it lands on 'investing' even though it also matches the saving sweep
-- conceptually — but the two name sets are disjoint, so order is not load-bearing.
UPDATE categories
SET flow_role = 'saving'
WHERE kind = 'transfer'
  AND flow_role IS NULL
  AND name = 'Savings Transfer';

UPDATE categories
SET flow_role = 'investing'
WHERE kind = 'transfer'
  AND flow_role IS NULL
  AND name IN ('Investment Transfer', 'Investing');

CREATE INDEX IF NOT EXISTS idx_categories_flow_role
  ON categories(user_id, flow_role) WHERE flow_role IS NOT NULL;
