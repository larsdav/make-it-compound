-- ============================================================================
-- 0030_realtime_coach_platform.sql — add coach platform tables to realtime
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- The /coach dashboard pitches a "live view" of every client. For that to
-- be true without manual page refreshes, three things have to broadcast:
--
--   coach_connections    new client accepts an invitation
--                        client disconnects from their coach
--                        admin manually removes a connection
--
--   client_invitations   coach sees their pending list update when a client
--                        accepts (status: pending → accepted), and the
--                        nightly job flips expired ones
--
--   coach_subscriptions  /coach/settings/billing reflects a Stripe webhook
--                        upsert without forcing the coach to refresh
--
-- The RLS-aware Realtime layer in Supabase respects the existing SELECT
-- policies on these tables, so:
--   • Coaches only receive events on their own coach_connections rows
--   • Coaches only receive events on their own client_invitations rows
--   • Coaches only receive events on their own coach_subscriptions row
--   • Admins receive everything via the is_admin() policy
--
-- Note 0022 specifically deferred coach_connections from realtime because at
-- that point the connection flow was entirely user-driven (clients typed a
-- code and got a router.refresh()). With the invitation flow added in 0028,
-- a coach can be onboarding a client in a different browser session, so
-- realtime is now the right tradeoff.
-- ============================================================================

do $$ begin
  alter publication supabase_realtime add table public.coach_connections;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.client_invitations;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.coach_subscriptions;
exception when duplicate_object then null; end $$;

-- session_notes are NOT added — they're coach-private with no peer view,
-- and updates only happen in the same surface they originate from, so
-- optimistic UI in the form is the right answer there (not realtime).

-- coach_profiles are NOT added — application_status changes are rare
-- (one-time admin approval) and already covered by the welcome email.
