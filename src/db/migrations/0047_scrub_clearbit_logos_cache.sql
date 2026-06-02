-- Migration 0047 — scrub clearbit-style merchant logos (compound-cache).
-- Apply to: compound-cache
--
-- Companion to 0046. merchant_intelligence rows seeded before Plaid Enrich
-- went live can still carry clearbit URLs in logo_url / brand_logo_url.
-- These feed back into transactions.merchant_logo_url on the next sync
-- (lib/plaid/sync.ts:603-605) so we have to scrub the source too.
-- The next Enrich drain populates a real Plaid CDN URL.

UPDATE merchant_intelligence
   SET logo_url = NULL
 WHERE logo_url LIKE '%clearbit.com%';

UPDATE merchant_intelligence
   SET brand_logo_url = NULL
 WHERE brand_logo_url LIKE '%clearbit.com%';
