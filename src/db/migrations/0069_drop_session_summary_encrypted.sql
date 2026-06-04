-- Migration 0069: drop session_notes.session_summary_encrypted.
-- Apply to: compound-sessions
--
-- This column was scaffolded for a Workers AI session-summary feature that was
-- never wired up. No application code reads or writes it. Confirmed by audit
-- 2026-06-04 — zero references in lib/, app/, or src/workers/.

-- SQLite has no DROP COLUMN before 3.35, but Cloudflare D1 runs SQLite 3.39+
-- so this is safe.
ALTER TABLE session_notes DROP COLUMN session_summary_encrypted;
