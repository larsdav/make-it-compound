-- ============================================================================
-- 0009_net_worth_delete_policy.sql — add owner-delete to net_worth_snapshots
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- The 0003 migration defined SELECT/INSERT/UPDATE policies but no DELETE.
-- That blocks any "delete my data" flow from removing a user's snapshots.
-- This migration adds the missing policy, matching the pattern in 0002.
-- ============================================================================

drop policy if exists "owner can delete net_worth_snapshots" on public.net_worth_snapshots;

create policy "owner can delete net_worth_snapshots"
  on public.net_worth_snapshots
  for delete
  using (user_id = auth.uid());
