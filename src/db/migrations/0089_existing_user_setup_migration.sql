-- Migration 0089 — existing-user budget-method migration (pre-Sprint-1 users).
-- Apply to: compound-core
--
-- Users who signed up before the budget-method system (Sprints 1-5) have no
-- budget_setup row and would sit on a method-less dashboard forever. These
-- two columns drive the one-time "Welcome back" interstitial that asks them
-- to pick a method:
--
--   setup_prompted_at         — when the /app/welcome-back interstitial was
--                               first shown (NULL = never prompted; the
--                               dashboard guard sends the user there once).
--   setup_completed_migration — 1 when the user completed budget setup via
--                               the migration path (analytics only —
--                               distinguishes migration completions from
--                               new-user onboarding completions).
--
-- Neither column is part of the middleware profile KV cache shape, so writes
-- here need no invalidateProfileCache call.

ALTER TABLE profiles ADD COLUMN setup_prompted_at TEXT;
ALTER TABLE profiles ADD COLUMN setup_completed_migration INTEGER NOT NULL DEFAULT 0;
