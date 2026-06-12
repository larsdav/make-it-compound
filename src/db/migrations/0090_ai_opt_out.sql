-- Migration 0090 — per-user AI processing opt-out.
-- Apply to: compound-core
--
-- Backs the Privacy Policy §9 "right to opt out of AI processing"
-- (versions bumped 2026-06-11). When set, every AI surface that processes
-- the user's transaction/budget data serves its deterministic fallback
-- instead of calling Workers AI (enforcement: lib/ai/opt-out.ts; the gate
-- map lives in specs/ai-features.md). Set by the admin from /admin/users
-- after an emailed request; not user-self-serve (the policy promises a
-- request flow, not a toggle).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0090_ai_opt_out.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0090_ai_opt_out.sql

ALTER TABLE profiles ADD COLUMN ai_opt_out INTEGER NOT NULL DEFAULT 0;
