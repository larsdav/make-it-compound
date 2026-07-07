-- Migration 0120 — milestone-celebration notification preference (WS-4).
-- Apply to: compound-core
--
-- One master toggle for the celebration bell + push moments: goal completed,
-- goal halfway, debt paid off, and weekly net-worth ladder milestones.
-- Default ON (opt-out model, like every other channel). Gated in
-- gateForNotificationType (lib/notification-prefs.ts); the celebration
-- helpers (lib/celebrations.ts) and the net-worth cron all route through
-- notify(), so the gate covers every celebration path.
--
-- Behavioral contract: specs/notifications-and-realtime.md §Milestone
-- celebrations.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0120_notif_prefs_milestones.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0120_notif_prefs_milestones.sql

ALTER TABLE notification_preferences
  ADD COLUMN milestones_enabled INTEGER NOT NULL DEFAULT 1;
