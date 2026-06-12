-- Migration 0098 — ledger-category→bucket links for budget methods.
-- Apply to: compound-core
--
-- The single-dropdown unification: a user links a LEDGER category (the
-- taxonomy every aggregate reads) to a method bucket once ("Always put
-- Dining in Eating out"), and from then on picking that category on a
-- transaction also assigns the bucket — the method chip becomes display +
-- override instead of a second mandatory dropdown.
--
-- Links are EXPLICIT (created from the chip's post-assign toast / mobile
-- prompt, last-write-wins per category), unlike migration 0097's merchant
-- rules which learn implicitly per merchant. Apply order in the lazy mapping
-- pass: merchant rules (specific) → category links (general) → Workers AI.
-- Link-driven mapping rows are written with source='rule'.
--
-- Scope is the BUDGET OWNER's user_id (Gap 2), same as mapping rows and
-- merchant rules. category_id references the ledger `categories` table
-- (household-shared); an ARCHIVED category's link simply stops matching new
-- picks (archived categories are never offered) — never auto-deleted.
--
-- target_id is the method's own assignment target — envelope_buckets.id,
-- zero_based_categories.id, custom snapshot bucket id, or the static
-- 50/30/20 key 'needs'|'wants'|'savings'. Cross-table, app-enforced; a link
-- whose target is soft-deleted/archived is a NON-match at apply time.
--
-- Behavioral contract: specs/budget-methods.md §Mapping rules & category links.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0098_method_category_links.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0098_method_category_links.sql

CREATE TABLE IF NOT EXISTS method_category_links (
  id          TEXT PRIMARY KEY,
  -- Budget OWNER id (not the acting household partner).
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method      TEXT NOT NULL
                CHECK (method IN ('envelope','zero_based','fifty_thirty_twenty','custom')),
  -- Ledger category (the taxonomy axis), NOT a method table id.
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  -- The assignment target (see header). App-enforced cross-table reference.
  target_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- One link per ledger category per (owner, method); re-linking overwrites.
  UNIQUE (user_id, method, category_id)
);
