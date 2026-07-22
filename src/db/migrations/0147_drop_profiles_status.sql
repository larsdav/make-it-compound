-- Apply to: compound-core
--
-- Drop the dead `profiles.status` column (+ its index).
--
-- The column ('invited'|'active'|'paused', default 'active') was part of the
-- original coach-invite design and never became load-bearing: no code path
-- ever read it, and the only writer was an admin Server Action with no UI
-- caller — every row has sat at the insert-time default 'active' forever,
-- regardless of subscription state. It is NOT billing state (that lives in
-- subscriptions.status / coach_subscriptions.status, written by the Paddle
-- webhook) and repeatedly reads as if it were — removed 2026-07-22 to close
-- that trap.
--
-- The inline CHECK is part of the column definition and drops with it
-- (verified against SQLite 3.50); the index must go first or DROP COLUMN
-- errors.

DROP INDEX IF EXISTS idx_profiles_status;
ALTER TABLE profiles DROP COLUMN status;
