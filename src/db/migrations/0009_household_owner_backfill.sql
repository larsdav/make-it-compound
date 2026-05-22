-- Migration 0009: Backfill household membership for existing owners
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0009_household_owner_backfill.sql
--
-- Before this migration, household membership was tracked two ways:
--   - Owners:  households.owner_id pointed at the user's profile
--   - Members: profiles.household_id pointed at the household
--
-- That dual-source representation let queries leak — an owner whose
-- profile.household_id was NULL could still see their household via the
-- owner_id OR clause in getUserHousehold. From the outside, "household_id
-- IS NULL" no longer meant "not in any household."
--
-- After this migration + the matching code change in lib/household.ts,
-- profiles.household_id is the single source of truth: owners + members
-- both have it set. A null value reliably means "not in any household."

UPDATE profiles
   SET household_id   = (SELECT id FROM households WHERE owner_id = profiles.id),
       household_role = 'owner',
       updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE id IN (SELECT owner_id FROM households)
   AND household_id IS NULL;
