-- Migration 0113 — record where a meeting-cadence next_session_at came from.
-- Apply to: compound-sessions

-- Bring-your-own-scheduler Tier B (booking ingest) sets next_session_at from a
-- client's embedded Calendly/Cal.com booking. This column distinguishes an
-- embed-ingested pointer from a coach's manual cadence edit, so the two don't
-- silently look identical (and so we can audit ingest coverage later).
--
-- Values: 'coach_manual' | 'calendly_embed' | 'calcom_embed' (NULL = pre-migration
-- rows / never set). Nullable, no default — a bare ADD COLUMN is safe in SQLite.

ALTER TABLE coach_meeting_cadences ADD COLUMN last_booking_source TEXT;
