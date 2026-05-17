-- ============================================================================
-- 0018_user_lifecycle.sql — onboarding progress, soft-delete, data exports
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Three concerns bundled together because they all touch the user lifecycle:
--
--   1. Onboarding progress       Track which step the user has reached so
--                                they resume where they left off and we can
--                                gate /app/* until they finish.
--
--   2. Soft-delete grace period  When a user requests deletion, mark a
--                                future deletion_scheduled_at instead of
--                                immediately wiping. A cron job hard-deletes
--                                rows whose scheduled time has passed.
--                                Until then, the user can cancel.
--
--   3. Data exports queue        Users request a full data export
--                                asynchronously; a background worker
--                                generates the file and emails it.
-- ============================================================================

-- ── 1. Onboarding tracking ─────────────────────────────────────────────────
-- Step index (0 = welcome, increasing through each wizard panel).
-- onboarding_completed_at is the canonical "done" flag — any non-null value
-- means the user has finished the wizard at least once.
alter table public.profiles
  add column if not exists onboarding_step          int  not null default 0,
  add column if not exists onboarding_completed_at  timestamptz;

-- Backfill: any pre-existing profile is treated as already onboarded.
-- New rows will have onboarding_completed_at = null until they finish
-- the wizard. We don't want to trap existing users in the gate the day
-- this migration runs.
update public.profiles
   set onboarding_completed_at = created_at,
       onboarding_step         = 4
 where onboarding_completed_at is null;

create index if not exists profiles_onboarding_incomplete_idx
  on public.profiles(id)
  where onboarding_completed_at is null;

-- ── 2. Soft-delete grace period ────────────────────────────────────────────
-- deletion_requested_at  — when the user clicked "delete"
-- deletion_scheduled_at  — when the hard delete becomes eligible (req+7d)
-- A non-null deletion_scheduled_at means the account is in the grace window;
-- sign-in flow redirects these users to the cancel page.
alter table public.profiles
  add column if not exists deletion_requested_at  timestamptz,
  add column if not exists deletion_scheduled_at  timestamptz;

create index if not exists profiles_deletion_scheduled_idx
  on public.profiles(deletion_scheduled_at)
  where deletion_scheduled_at is not null;

-- ── 3. data_exports table ──────────────────────────────────────────────────
do $$ begin
  create type data_export_format as enum ('json', 'csv');
exception when duplicate_object then null; end $$;

do $$ begin
  create type data_export_status as enum (
    'pending', 'processing', 'completed', 'failed', 'dead_letter'
  );
exception when duplicate_object then null; end $$;

create table if not exists public.data_exports (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  format          data_export_format not null,
  status          data_export_status not null default 'pending',
  requested_at    timestamptz not null default now(),
  started_at      timestamptz,
  completed_at    timestamptz,
  attempts        int not null default 0,
  last_error      text,
  -- Counts per table for the user-facing receipt
  row_counts      jsonb,
  -- Email destination resolved at request time
  recipient_email text,
  -- Optional: URL if we ever store the file (today we email it inline)
  file_url        text,
  file_size_bytes int
);

create index if not exists data_exports_pending_idx
  on public.data_exports(status, requested_at)
  where status = 'pending';
create index if not exists data_exports_user_idx
  on public.data_exports(user_id);

alter table public.data_exports enable row level security;

drop policy if exists "owner read own exports"    on public.data_exports;
drop policy if exists "owner insert own exports"  on public.data_exports;
drop policy if exists "admin read exports"        on public.data_exports;

create policy "owner read own exports"
  on public.data_exports for select
  using (user_id = auth.uid());

create policy "owner insert own exports"
  on public.data_exports for insert
  with check (user_id = auth.uid());

create policy "admin read exports"
  on public.data_exports for select
  using (public.is_admin());

-- ── claim_next_data_export() ───────────────────────────────────────────────
-- Same SELECT FOR UPDATE SKIP LOCKED pattern as claim_next_sync_job.
create or replace function public.claim_next_data_export()
  returns public.data_exports
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  claimed public.data_exports;
begin
  update public.data_exports
     set status     = 'processing',
         started_at = now(),
         attempts   = attempts + 1
   where id = (
     select id
       from public.data_exports
      where status = 'pending'
        and requested_at <= now()
      order by requested_at asc
      limit 1
      for update skip locked
   )
   returning * into claimed;

  return claimed;
end;
$$;
