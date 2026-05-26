-- Migration 0033: white-label branding for Pro-tier coaches.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0033_coach_branding.sql
--
-- Why: Pro-tier coaches ($199/mo) get "Coached by {coach name}" in their
-- clients' sidebar and an optional logo on transactional emails. Major
-- retention lever — coaches' clients see their brand inside the product,
-- so churning means rebranding to "just Compound."
--
-- Stored on coach_profiles directly; gating to pro plan is enforced in
-- the read path (lib/coach/branding.ts), not in the schema, so a coach
-- who downgrades doesn't lose their data on the way down.

ALTER TABLE coach_profiles ADD COLUMN brand_logo_r2_key TEXT;
ALTER TABLE coach_profiles ADD COLUMN brand_color       TEXT;    -- "#RRGGBB"
ALTER TABLE coach_profiles ADD COLUMN brand_tagline     TEXT;    -- ≤80 chars
