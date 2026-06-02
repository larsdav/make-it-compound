-- Migration 0046 — scrub clearbit-style merchant logos (compound-ledger).
-- Apply to: compound-ledger
--
-- The legacy domain-guess logo path (lib/merchants/logo.ts, retired when
-- Plaid Enrich went live) stamped `https://logo.clearbit.com/<domain>`
-- URLs into transactions.merchant_logo_url. clearbit.com isn't on our
-- CSP img-src allowlist, so the browser blocks every one of those loads
-- with a console error. NULL them out — Plaid Enrich's logo_url /
-- brand_logo_url already covers these merchants on the next sync, and
-- MerchantAvatar falls back to the category emoji until then.

UPDATE transactions
   SET merchant_logo_url = NULL
 WHERE merchant_logo_url LIKE '%clearbit.com%';
