-- ============================================================================
-- 0022_realtime.sql — enable Supabase Realtime on user-visible tables
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Realtime in Supabase works by replicating selected tables to the
-- `supabase_realtime` publication. The client subscribes via the `realtime`
-- service which respects RLS — users only receive changes for rows they're
-- allowed to read.
--
-- Tables added here:
--
--   transactions               Plaid sync inserts rows; user actions (manual
--                              add, category change) update them. The portal
--                              listens so a webhook-driven sync surfaces
--                              immediately.
--
--   accounts                   Plaid sync updates balances. The portal lists
--                              accounts and dashboard totals on the same
--                              page.
--
--   plaid_items                Status flips to `needs_reauth` when Plaid
--                              raises an item error. Surfacing this lets us
--                              show a re-connect banner without a refresh.
--
--   transactions_sync_queue    Drives the in-progress / completed indicator
--                              in the portal header. A worker run inserts
--                              + updates rows; the indicator subscribes.
--
--   subscriptions              Stripe webhook updates status. A user who's
--                              on /app/settings/billing watching their
--                              subscription expire sees the status flip in
--                              real time.
--
--   coach_access_log           The customer's transparency log on
--                              /app/settings/coach updates as new coach
--                              access events land.
--
-- We do NOT add coach_connections to realtime: connection lifecycle is
-- already driven by user actions that already trigger router.refresh(),
-- and surfacing pending/removed rows real-time isn't a win.
-- ============================================================================

-- Wrap each add in a DO block — `ALTER PUBLICATION ... ADD TABLE` errors if
-- the table is already in the publication. This makes the migration safe to
-- re-run on environments where someone enabled realtime via the dashboard.
do $$ begin
  alter publication supabase_realtime add table public.transactions;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.accounts;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.plaid_items;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.transactions_sync_queue;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.subscriptions;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.coach_access_log;
exception when duplicate_object then null; end $$;
