-- ============================================================================
-- 0019_health_check.sql — single-row probe table for /api/health
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- The health check needs the smallest possible read to confirm Supabase is
-- reachable: one row, one column. RLS is enabled with NO policies, so no
-- client (anon, authenticated, or otherwise) can read it. The service role
-- key bypasses RLS — only that path can probe it.
-- ============================================================================

create table if not exists public.health_check (
  id smallint primary key check (id = 1)
);

-- Ensure the single canonical probe row exists. Idempotent — ON CONFLICT
-- means re-running the migration leaves the row unchanged.
insert into public.health_check (id) values (1)
  on conflict (id) do nothing;

alter table public.health_check enable row level security;

-- No policies are defined. With RLS enabled and no policies, Postgres
-- denies every action for the anon and authenticated roles. The service
-- role key bypasses RLS, so server-side probes still succeed.
