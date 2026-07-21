-- Migration 0143 — accounts.tax_treatment (HSA vault + FIRE planning, Phase A).
-- Apply to: compound-core
--
-- One column serving two features (docs/financial-planning-plan.md):
--   • The HSA vault needs a durable "this account IS an HSA" identity —
--     today Plaid's `hsa` subtype collapses to subtype='other' in
--     app/api/plaid/exchange/route.ts and HSAs are only recognizable by
--     their user-chosen name.
--   • The FIRE planning engine needs tax buckets (taxable / traditional /
--     roth / hsa) to project contribution and drawdown treatment.
--
-- Values: 'taxable' | 'traditional' | 'roth' | 'hsa' | '529' | 'cash'.
-- NULL = untagged/unknown (every pre-migration row). NULL is a legal steady
-- state — surfaces that read it must treat NULL as "no tax bucket", never
-- default it to 'taxable' (a wrong bucket silently mis-projects for years).
--
-- Deliberately NOT a subtype: changing the subtype CHECK requires a full
-- table rebuild (the 0082 pattern) and subtype is Plaid's product taxonomy,
-- orthogonal to tax treatment (a 'money market' can be taxable OR inside an
-- IRA). ADD COLUMN with CHECK is additive and expand/contract-safe; the
-- CHECK passes NULL by construction.
--
-- Population: the Plaid exchange route maps Plaid subtypes on link
-- (hsa→hsa, roth/roth 401k→roth, 401k/403b/457b/ira/…→traditional,
-- 529→529, brokerage→taxable, checking/savings/cd/money market→cash);
-- manual accounts get a picker in AccountsManager. Existing rows stay NULL
-- until the user tags them (no backfill — we can't guess tax treatment
-- from name).
--
-- NOTE (schema-drift): like the 0106 home_value_* columns, this column is
-- NOT folded into core.sql's accounts CREATE TABLE — migration 0082 rebuilds
-- accounts via `INSERT INTO accounts_new SELECT * FROM accounts` into a
-- 16-column table, so any post-0082 column in the base snapshot breaks the
-- replay. Allow-listed in __tests__/db/schema-drift.test.ts.
--
-- Behavioral contract: specs/financial-planning.md (added with this work).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0143_accounts_tax_treatment.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0143_accounts_tax_treatment.sql

ALTER TABLE accounts ADD COLUMN tax_treatment TEXT
  CHECK (tax_treatment IN ('taxable','traditional','roth','hsa','529','cash'));

-- The HSA vault surface lists a household's HSA accounts; partial index keeps
-- the scan off the (much larger) untagged majority.
CREATE INDEX IF NOT EXISTS idx_accounts_tax_treatment
  ON accounts(user_id, tax_treatment) WHERE tax_treatment IS NOT NULL;
