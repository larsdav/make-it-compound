-- ============================================================================
-- 0029_fix_coach_profiles_rls.sql — drop unsafe UPDATE policy on coach_profiles
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Bug fix for migration 0028.
--
-- The "coach updates own profile" policy tried to freeze the approval columns
-- (application_status, client_limit) via a WITH CHECK subquery that compared
-- against the SAME row being updated:
--
--     create policy "coach updates own profile" on coach_profiles
--       for update using (id = auth.uid())
--       with check (
--         id = auth.uid()
--         and application_status = (select cp.application_status
--                                     from coach_profiles cp
--                                    where cp.id = auth.uid())
--         and client_limit = (select cp.client_limit
--                               from coach_profiles cp
--                              where cp.id = auth.uid())
--       );
--
-- Postgres evaluates WITH CHECK *after* the UPDATE applies, so the subquery
-- reads the new row, not the old. Net effect: a coach with a valid session
-- could PATCH their own application_status to 'approved' and bypass the
-- admin review flow.
--
-- The right pattern is the one every other coach platform table already uses
-- (per migration 0028 + 0021): no INSERT/UPDATE/DELETE policy at all. The app
-- routes every coach-profile mutation through a Server Action that uses the
-- service-role admin client, which bypasses RLS — and which we audit.
--
-- See lib/coach/applications.ts (admin-only writes) and
-- app/(coach)/coach/settings/actions.ts (coach self-updates) for the
-- service-role write paths.
--
-- Note: the SELECT policies stay intact — coaches can still read their own
-- profile, the public sees approved coaches, admin sees everything.
-- ============================================================================

drop policy if exists "coach updates own profile" on public.coach_profiles;

-- Re-assert the policies that should remain, to make this migration a
-- complete authoritative snapshot of the table's policy set.
drop policy if exists "coach reads own profile"        on public.coach_profiles;
drop policy if exists "public reads approved coaches"  on public.coach_profiles;
drop policy if exists "admin reads all coach profiles" on public.coach_profiles;
drop policy if exists "admin writes coach profiles"    on public.coach_profiles;

create policy "coach reads own profile" on public.coach_profiles
  for select using (id = auth.uid());

create policy "public reads approved coaches" on public.coach_profiles
  for select using (application_status = 'approved' and is_accepting_clients = true);

create policy "admin reads all coach profiles" on public.coach_profiles
  for select using (public.is_admin());

create policy "admin writes coach profiles" on public.coach_profiles
  for all using (public.is_admin()) with check (public.is_admin());

comment on table public.coach_profiles is
  'Compound for Coaches profile. RLS: coach reads own; public reads approved + accepting; admin reads/writes all. Coach edits go through server actions using the service-role client.';
