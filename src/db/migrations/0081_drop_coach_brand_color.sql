-- Migration 0081: drop the Pro-tier coach white-label BRAND COLOR.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0081_drop_coach_brand_color.sql
--
-- Why: the brand_color override repainted every `brand-green` accent across a
-- connected client's entire portal at runtime (via the --brand-accent CSS var).
-- A poorly-chosen color (e.g. a dark maroon) turned the whole app an ugly,
-- low-contrast brown — high blast radius for a cosmetic feature. The logo +
-- tagline white-label (brand_logo_r2_key, brand_tagline) are retained; only the
-- full-app color repaint is removed. See app/globals.css (the --brand-accent
-- indirection is reverted to a literal) and app/(app)/layout.tsx (the brandStyle
-- override is removed).

ALTER TABLE coach_profiles DROP COLUMN brand_color;
