-- Migration 0085 — coach invites carry the pre-selected budget method (Sprint 2).
-- Apply to: compound-sessions
--
-- Snapshot of the coach's methodology settings at invite-creation time.
-- budget_method NULL on all pre-existing invitations (redemption then leaves
-- coach_connections.budget_method NULL and resolution falls through).
--
-- Apply command:
--   npx wrangler d1 execute compound-sessions      --remote --file=src/db/migrations/0085_invitations_budget_method.sql
--   npx wrangler d1 execute compound-sessions-dev  --remote --file=src/db/migrations/0085_invitations_budget_method.sql

ALTER TABLE client_invitations ADD COLUMN budget_method TEXT;
ALTER TABLE client_invitations ADD COLUMN allow_client_choice INTEGER NOT NULL DEFAULT 0;
