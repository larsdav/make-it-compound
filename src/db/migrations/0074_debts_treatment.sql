-- Migration 0074 — debts.treatment override (compound-core).
-- Apply to: compound-core
--
-- A user/coach override for how a debt is classified by the Freedom engine
-- (lib/freedom.ts classifyDebt). Without it, classification is purely
-- type + APR: credit_card/personal/medical → toxic ("payoff"), mortgage →
-- strategic, auto/student_loan/other → toxic iff APR ≥ 6% (TOXIC_APR_THRESHOLD_BPS).
--
-- The override lets someone say "I know this 8% student loan is technically
-- toxic, but I'm carrying it on purpose" (strategic) or "this 4% loan stresses
-- me out — put it in the debt-free countdown" (payoff).
--
-- Valid values (enforced in the app layer + this CHECK):
--   NULL / 'auto'  — classify by type + APR (default; today's behavior)
--   'payoff'       — force toxic: include in the debt-free countdown
--   'strategic'    — force productive: carry it, exclude from the countdown
--
-- The engine already accepts this as input (lib/freedom.ts FreedomDebt.treatment);
-- this column is what finally backs it. NULL is treated identically to 'auto'.
--
-- Apply to BOTH compound-core and compound-core-dev, then audit parity with
--   SELECT sql FROM sqlite_master WHERE type='table' AND name='debts';
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0074_debts_treatment.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0074_debts_treatment.sql

ALTER TABLE debts ADD COLUMN treatment TEXT
  CHECK (treatment IN ('auto', 'payoff', 'strategic'));
