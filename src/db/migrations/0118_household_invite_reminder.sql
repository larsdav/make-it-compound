-- Migration 0118 — household-invite expiry reminder (growth plan WS-7).
-- Apply to: compound-core
--
-- One-shot dedup marker for the 48h-before-expiry reminder the daily cron
-- (src/workers/cron/daily.ts, remindExpiringHouseholdInvites) emails to a
-- pending invitee. The reminder ROTATES the invite token — the DB stores only
-- the sha256 hash (lib/household.ts), so the original link can't be
-- re-rendered; the reminder carries a fresh link that supersedes the original
-- email's. Expiry is unchanged; NULL = no reminder sent yet.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0118_household_invite_reminder.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0118_household_invite_reminder.sql

ALTER TABLE household_invitations ADD COLUMN reminder_sent_at TEXT;
