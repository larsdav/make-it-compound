-- ============================================================================
-- 0028_coach_platform.sql — Compound for Coaches (B2B platform)
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- This migration introduces the schema for the B2B "Compound for Coaches"
-- product alongside the existing consumer Compound app.
--
--   coach_profiles        public-facing coach record. One row per approved
--                         coach. Application_status drives the apply→approve
--                         flow. The connection_code on profiles is moved
--                         here (kept as a denorm column on profiles for
--                         backwards-compat with /api/coach/connect).
--
--   coach_subscriptions   B2B billing — separate from consumer `subscriptions`
--                         because coaches pay platform fees independent of
--                         any consumer plan. Service-role writes only.
--
--   session_notes         Coach-private notes attached to a (coach, client)
--                         pair. Encrypted at rest with the coaching_notes
--                         AES-256-GCM domain. Clients NEVER read these.
--
--   client_invitations    Coach-initiated invitations carrying a one-time
--                         token. Consumed at /signup?invite=<token>.
--
-- ============================================================================

-- ── coach_application_status enum ───────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_type where typname = 'coach_application_status') then
    create type coach_application_status as enum ('pending', 'approved', 'rejected', 'withdrawn');
  end if;
end$$;

-- ── coach_subscription_plan enum ───────────────────────────────────────────
-- Three pricing tiers: starter ($49 / 10 clients), growth ($99 / 30 clients),
-- pro ($199 / unlimited — encoded as a high cap so the same check fits).
do $$
begin
  if not exists (select 1 from pg_type where typname = 'coach_subscription_plan') then
    create type coach_subscription_plan as enum ('starter', 'growth', 'pro');
  end if;
end$$;

-- ── client_invitation_status enum ──────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_type where typname = 'client_invitation_status') then
    create type client_invitation_status as enum ('pending', 'accepted', 'expired', 'revoked');
  end if;
end$$;

-- ── coach_profiles ──────────────────────────────────────────────────────────
create table if not exists public.coach_profiles (
  id                      uuid primary key references public.profiles(id) on delete cascade,
  display_name            text not null,
  bio                     text,
  specialties             text[] not null default '{}'::text[],
  website                 text,
  connection_code         text,              -- mirrors profiles.coach_connection_code; null until approved
  application_status      coach_application_status not null default 'pending',
  application_data        jsonb,             -- snapshot of submitted application form
  approved_at             timestamptz,
  approved_by             uuid references public.profiles(id),
  rejected_at             timestamptz,
  rejection_reason        text,
  is_accepting_clients    boolean not null default true,
  client_limit            integer not null default 30,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create unique index if not exists coach_profiles_connection_code_unique
  on public.coach_profiles(connection_code)
  where connection_code is not null;

create index if not exists coach_profiles_status_idx
  on public.coach_profiles(application_status, created_at desc);

drop trigger if exists coach_profiles_set_updated_at on public.coach_profiles;
create trigger coach_profiles_set_updated_at
  before update on public.coach_profiles
  for each row execute function public.tg_set_updated_at();

alter table public.coach_profiles enable row level security;

drop policy if exists "coach reads own profile"        on public.coach_profiles;
drop policy if exists "coach updates own profile"      on public.coach_profiles;
drop policy if exists "public reads approved coaches"  on public.coach_profiles;
drop policy if exists "admin reads all coach profiles" on public.coach_profiles;
drop policy if exists "admin writes coach profiles"    on public.coach_profiles;

create policy "coach reads own profile" on public.coach_profiles
  for select using (id = auth.uid());

create policy "coach updates own profile" on public.coach_profiles
  for update using (id = auth.uid())
  -- Status / approval columns are NOT updatable from this policy because the
  -- check clause forbids changing them. Only admin/service-role can flip
  -- approval state.
  with check (
    id = auth.uid()
    and application_status = (select cp.application_status from public.coach_profiles cp where cp.id = auth.uid())
    and client_limit = (select cp.client_limit from public.coach_profiles cp where cp.id = auth.uid())
  );

create policy "public reads approved coaches" on public.coach_profiles
  for select using (application_status = 'approved' and is_accepting_clients = true);

create policy "admin reads all coach profiles" on public.coach_profiles
  for select using (public.is_admin());

create policy "admin writes coach profiles" on public.coach_profiles
  for all using (public.is_admin()) with check (public.is_admin());

-- ── coach_subscriptions ────────────────────────────────────────────────────
create table if not exists public.coach_subscriptions (
  id                            uuid primary key default gen_random_uuid(),
  coach_id                      uuid not null unique references public.profiles(id) on delete cascade,
  stripe_customer_id            text unique,
  stripe_subscription_id        text unique,
  plan                          coach_subscription_plan not null,
  status                        subscription_status not null,
  client_limit                  integer not null,
  covers_client_subscriptions   boolean not null default false,
  trial_ends_at                 timestamptz,
  current_period_ends_at        timestamptz,
  cancelled_at                  timestamptz,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now()
);

create index if not exists coach_subscriptions_status_idx on public.coach_subscriptions(status);
create index if not exists coach_subscriptions_stripe_cust on public.coach_subscriptions(stripe_customer_id);
create index if not exists coach_subscriptions_stripe_sub on public.coach_subscriptions(stripe_subscription_id);

drop trigger if exists coach_subscriptions_set_updated_at on public.coach_subscriptions;
create trigger coach_subscriptions_set_updated_at
  before update on public.coach_subscriptions
  for each row execute function public.tg_set_updated_at();

alter table public.coach_subscriptions enable row level security;

drop policy if exists "coach reads own coach sub"        on public.coach_subscriptions;
drop policy if exists "admin reads all coach subs"      on public.coach_subscriptions;

create policy "coach reads own coach sub" on public.coach_subscriptions
  for select using (coach_id = auth.uid());

create policy "admin reads all coach subs" on public.coach_subscriptions
  for select using (public.is_admin());

-- No INSERT/UPDATE/DELETE policies — only the Stripe webhook handler writes
-- via service-role key.

-- ── session_notes ──────────────────────────────────────────────────────────
-- Coach-private notes per (coach, client). NEVER readable by the client.
-- Body is encrypted at rest via lib/encryption.encrypt(..., "coaching_notes").
create table if not exists public.session_notes (
  id            uuid primary key default gen_random_uuid(),
  coach_id      uuid not null references public.profiles(id) on delete cascade,
  client_id     uuid not null references public.profiles(id) on delete cascade,
  note          text not null,                                -- ciphertext (enc:v1:…)
  session_date  date not null default current_date,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (coach_id <> client_id)
);

create index if not exists session_notes_coach_client_idx
  on public.session_notes(coach_id, client_id, session_date desc);

create index if not exists session_notes_client_idx
  on public.session_notes(client_id);

drop trigger if exists session_notes_set_updated_at on public.session_notes;
create trigger session_notes_set_updated_at
  before update on public.session_notes
  for each row execute function public.tg_set_updated_at();

alter table public.session_notes enable row level security;

drop policy if exists "coach reads own notes"   on public.session_notes;
drop policy if exists "coach writes own notes"  on public.session_notes;
drop policy if exists "admin reads all notes"   on public.session_notes;

create policy "coach reads own notes" on public.session_notes
  for select using (coach_id = auth.uid());

create policy "coach writes own notes" on public.session_notes
  for all using (coach_id = auth.uid()) with check (coach_id = auth.uid());

create policy "admin reads all notes" on public.session_notes
  for select using (public.is_admin());

-- Note: NO client-side policy. Even with public.is_coach_of(client_id) we do
-- not grant clients read access here. Coach notes are a strict privacy
-- boundary.

-- ── client_invitations ─────────────────────────────────────────────────────
create table if not exists public.client_invitations (
  id              uuid primary key default gen_random_uuid(),
  coach_id        uuid not null references public.profiles(id) on delete cascade,
  invited_email   text not null,
  personal_message text,
  status          client_invitation_status not null default 'pending',
  token           text not null unique,                     -- 32-byte hex, server-generated
  expires_at      timestamptz not null,                     -- created_at + 7 days
  accepted_at     timestamptz,
  accepted_by_user_id uuid references public.profiles(id),
  created_at      timestamptz not null default now()
);

create index if not exists client_invitations_coach_idx
  on public.client_invitations(coach_id, created_at desc);

create index if not exists client_invitations_pending_idx
  on public.client_invitations(expires_at)
  where status = 'pending';

create index if not exists client_invitations_email_idx
  on public.client_invitations(invited_email);

alter table public.client_invitations enable row level security;

drop policy if exists "coach reads own invitations"  on public.client_invitations;
drop policy if exists "admin reads all invitations" on public.client_invitations;

create policy "coach reads own invitations" on public.client_invitations
  for select using (coach_id = auth.uid());

create policy "admin reads all invitations" on public.client_invitations
  for select using (public.is_admin());

-- Writes go through server-side service-role only — token never reaches RLS.

-- ── Helper: active_client_count ────────────────────────────────────────────
-- Used by limits-enforcement code to compare against coach_subscriptions.client_limit
-- or coach_profiles.client_limit (whichever is authoritative).
create or replace function public.coach_active_client_count(p_coach_id uuid)
  returns integer
  language sql
  security definer
  stable
  set search_path = public
as $$
  select count(*)::int
    from public.coach_connections
   where coach_id = p_coach_id
     and status   = 'active';
$$;

-- ── Helper: coach_has_active_subscription ──────────────────────────────────
-- True when the coach holds a current coach_subscriptions row in trialing/active.
create or replace function public.coach_has_active_subscription(p_coach_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1 from public.coach_subscriptions
     where coach_id = p_coach_id
       and status in ('trialing', 'active')
  );
$$;

-- ── Helper: expire_stale_invitations ───────────────────────────────────────
-- Wire into the daily-cost-monitor (or another nightly job) so pending
-- invitations past their expires_at are flipped to status='expired'.
create or replace function public.expire_stale_client_invitations()
  returns integer
  language sql
  security definer
  set search_path = public
as $$
  with updated as (
    update public.client_invitations
       set status = 'expired'
     where status = 'pending'
       and expires_at < now()
    returning 1
  )
  select count(*)::int from updated;
$$;

-- ── Backfill: coach_profiles for any existing role='coach' / 'admin' user ──
-- Existing admin/coach users with a coach_connection_code in profiles should
-- have a corresponding coach_profiles row in 'approved' status so the new
-- code paths see them immediately.
insert into public.coach_profiles (id, display_name, application_status, approved_at, connection_code)
select
  p.id,
  coalesce(p.full_name, 'Coach'),
  'approved',
  now(),
  p.coach_connection_code
from public.profiles p
where p.role in ('coach', 'admin')
  and not exists (select 1 from public.coach_profiles cp where cp.id = p.id)
on conflict (id) do nothing;
