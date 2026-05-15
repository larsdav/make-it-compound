-- ============================================================================
-- 0001_functions.sql — shared helper functions referenced throughout RLS
-- ============================================================================
-- Run in Supabase SQL Editor before 0002_budgeting.sql
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Functions defined here:
--   public.is_admin()         — returns true if auth.uid() is an admin
--   public.tg_set_updated_at() — trigger that bumps updated_at on row update
--
-- These were previously created manually in the Supabase SQL editor.
-- This migration brings them under version control so a fresh
-- `supabase db reset` produces an identical database.
-- ============================================================================

-- ── is_admin() ──────────────────────────────────────────────────────────────
-- Used by every RLS policy that grants admin-wide read access.
-- SECURITY DEFINER lets the function bypass RLS on `profiles` so the policy
-- check itself doesn't recurse. STABLE so the planner can cache within a query.
create or replace function public.is_admin()
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
  );
$$;

-- ── tg_set_updated_at() ─────────────────────────────────────────────────────
-- Used by `before update` triggers across tables with an `updated_at` column.
create or replace function public.tg_set_updated_at()
  returns trigger
  language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
