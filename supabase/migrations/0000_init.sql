-- ============================================================================
-- 0000_init.sql — profiles and invites tables (bootstrap)
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- This migration creates the two tables that all other migrations depend on.
-- They were originally created manually in the Supabase SQL Editor; this file
-- brings them under version control so a fresh `supabase db reset` works.
--
-- profiles is a 1:1 extension of auth.users. Supabase creates the auth.users
-- row; a trigger creates the matching profiles row automatically.
--
-- invites is the email-based invite system that gates magic-link sign-in.
-- Only users with a valid unexpired invite can receive a magic link.
-- ============================================================================

-- ── Enums ───────────────────────────────────────────────────────────────────

do $$ begin
  create type user_role as enum ('user', 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create type client_status as enum ('invited', 'active', 'paused');
exception when duplicate_object then null; end $$;

-- ── profiles ─────────────────────────────────────────────────────────────────
-- Extended user info. id mirrors auth.users.id exactly (same UUID).

create table if not exists public.profiles (
  id                    uuid primary key references auth.users(id) on delete cascade,
  full_name             text,
  role                  user_role not null default 'user',
  status                client_status not null default 'invited',
  household_size        integer check (household_size > 0),
  monthly_income_cents  bigint,
  coaching_notes        text,
  invited_by            uuid,             -- FK added in 0012 after table exists
  last_active_at        timestamptz,      -- stamped by trigger in 0013
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists profiles_role_idx   on public.profiles(role);
create index if not exists profiles_status_idx on public.profiles(status);

alter table public.profiles enable row level security;

-- Drop and recreate policies so migration is re-runnable.
drop policy if exists "users can read own profile"   on public.profiles;
drop policy if exists "users can update own profile" on public.profiles;
drop policy if exists "admins can read all profiles" on public.profiles;
drop policy if exists "admins can update profiles"   on public.profiles;

create policy "users can read own profile"
  on public.profiles for select
  using (id = auth.uid());

create policy "users can update own profile"
  on public.profiles for update
  using (id = auth.uid())
  with check (id = auth.uid());

create policy "admins can read all profiles"
  on public.profiles for select
  using (public.is_admin());

create policy "admins can update profiles"
  on public.profiles for update
  using (public.is_admin());

-- ── Trigger: auto-create profile on user signup ──────────────────────────────

create or replace function public.tg_create_profile()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  insert into public.profiles (id, created_at, updated_at)
  values (new.id, now(), now())
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.tg_create_profile();

-- ── invites ──────────────────────────────────────────────────────────────────
-- Admin-created email invites. The sign-in flow gates magic links to:
--   • existing auth users, OR
--   • an unredeemed unexpired invite for that email.

create table if not exists public.invites (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  invited_by    uuid references public.profiles(id) on delete set null,
  expires_at    timestamptz not null default now() + interval '7 days',
  redeemed_at   timestamptz,
  created_at    timestamptz not null default now(),
  -- Pre-filled profile fields (added in 0012, included here for completeness)
  first_name    text,
  last_name     text,
  household_size integer check (household_size > 0)
);

create index if not exists invites_email_idx      on public.invites(email);
create index if not exists invites_expires_idx    on public.invites(expires_at);
create index if not exists invites_redeemed_idx   on public.invites(redeemed_at);

alter table public.invites enable row level security;

drop policy if exists "admins can manage invites" on public.invites;
drop policy if exists "admins can read invites"   on public.invites;
drop policy if exists "admins can insert invites" on public.invites;
drop policy if exists "admins can update invites" on public.invites;
drop policy if exists "admins can delete invites" on public.invites;

create policy "admins can read invites"
  on public.invites for select
  using (public.is_admin());

create policy "admins can insert invites"
  on public.invites for insert
  with check (public.is_admin());

create policy "admins can update invites"
  on public.invites for update
  using (public.is_admin());

create policy "admins can delete invites"
  on public.invites for delete
  using (public.is_admin());

-- ── updated_at trigger on profiles ───────────────────────────────────────────

drop trigger if exists set_updated_at on public.profiles;
create trigger set_updated_at
  before update on public.profiles
  for each row execute function public.tg_set_updated_at();
