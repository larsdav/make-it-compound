-- 0044_profile_preferred_timezone.sql
-- Apply to: compound-core
--
-- Adds preferred_timezone to profiles. TimezoneSync detects the browser's
-- IANA zone on mount and persists it; downstream pages (forecast, bills,
-- subscriptions, dashboard) use it to compute month/day boundaries in the
-- user's local time instead of UTC.

ALTER TABLE profiles ADD COLUMN preferred_timezone TEXT;
