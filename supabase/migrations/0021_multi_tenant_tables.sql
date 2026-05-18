-- ============================================================================
-- 0021_multi_tenant_tables.sql — multi-tenant SaaS schema
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Adds three new tables, one new helper function, additive SELECT policies
-- for coach access on every owned-data table, and backfills for existing
-- data so the deploy is non-disruptive.
--
--   coach_connections   one row per (customer, coach) relationship. Status
--                       'pending' → 'active' → 'removed'. A customer can
--                       have at most one active coach at a time.
--
--   subscriptions       one row per user. Billing state mirrored from Stripe
--                       via the /api/webhooks/stripe handler. Service-role
--                       only writes.
--
--   coach_access_log    append-only audit of every time a coach views a
--                       customer's data via /coach/*.
--
-- Helper: is_coach_of(customer_uuid) — true if the current auth.uid() has an
-- active coach_connection as the coach for that customer. Used in RLS.
--
-- RLS strategy: existing per-table "owner_or_admin" policies are LEFT INTACT
-- (no policy drops). New permissive SELECT policies are ADDED so coaches can
-- read connected customers' data. Write operations remain restricted to the
-- owner (and service role) — coaches cannot mutate customer data.
-- ============================================================================

-- ── profiles.coach_connection_code ──────────────────────────────────────────
-- Public-facing code customers type to connect with a coach. Format MIC-XXXXXX
-- where X is from {A-Z minus I,L,O} ∪ {2-9} (31 chars). Generated when a user
-- becomes a coach or admin. Unique when present; null for customer accounts.
alter table public.profiles
  add column if not exists coach_connection_code text;

create unique index if not exists profiles_coach_code_unique
  on public.profiles(coach_connection_code)
  where coach_connection_code is not null;

-- ── coach_connections ───────────────────────────────────────────────────────
create table if not exists public.coach_connections (
  id            uuid primary key default gen_random_uuid(),
  customer_id   uuid not null references public.profiles(id) on delete cascade,
  coach_id      uuid not null references public.profiles(id) on delete cascade,
  status        coach_connection_status not null default 'active',
  invited_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  removed_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- A user can't be their own coach.
  check (customer_id <> coach_id)
);

-- One active connection per customer (the spec's customer-side UI assumes
-- a single coach). Historical 'removed' rows can coexist.
create unique index if not exists coach_connections_one_active_per_customer
  on public.coach_connections(customer_id)
  where status = 'active';

create index if not exists coach_connections_coach_idx
  on public.coach_connections(coach_id, status);
create index if not exists coach_connections_customer_idx
  on public.coach_connections(customer_id, status);

drop trigger if exists set_updated_at on public.coach_connections;
create trigger set_updated_at
  before update on public.coach_connections
  for each row execute function public.tg_set_updated_at();

alter table public.coach_connections enable row level security;

drop policy if exists "customer reads own coach connections"  on public.coach_connections;
drop policy if exists "coach reads own coach connections"     on public.coach_connections;
drop policy if exists "admin reads all coach connections"     on public.coach_connections;

create policy "customer reads own coach connections"
  on public.coach_connections for select
  using (customer_id = auth.uid());

create policy "coach reads own coach connections"
  on public.coach_connections for select
  using (coach_id = auth.uid());

create policy "admin reads all coach connections"
  on public.coach_connections for select
  using (public.is_admin());

-- No INSERT / UPDATE / DELETE policies — every mutation goes through a
-- server route that uses the service-role key.

-- ── subscriptions ───────────────────────────────────────────────────────────
create table if not exists public.subscriptions (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null unique references public.profiles(id) on delete cascade,
  stripe_customer_id     text unique,
  stripe_subscription_id text unique,
  plan                   subscription_plan not null,
  status                 subscription_status not null,
  trial_ends_at          timestamptz,
  current_period_ends_at timestamptz,
  cancelled_at           timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists subscriptions_user_idx     on public.subscriptions(user_id);
create index if not exists subscriptions_status_idx   on public.subscriptions(status);
create index if not exists subscriptions_stripe_cust  on public.subscriptions(stripe_customer_id);
create index if not exists subscriptions_stripe_sub   on public.subscriptions(stripe_subscription_id);

drop trigger if exists set_updated_at on public.subscriptions;
create trigger set_updated_at
  before update on public.subscriptions
  for each row execute function public.tg_set_updated_at();

alter table public.subscriptions enable row level security;

drop policy if exists "user reads own subscription"     on public.subscriptions;
drop policy if exists "admin reads all subscriptions"   on public.subscriptions;

create policy "user reads own subscription"
  on public.subscriptions for select
  using (user_id = auth.uid());

create policy "admin reads all subscriptions"
  on public.subscriptions for select
  using (public.is_admin());

-- No INSERT / UPDATE / DELETE policies — only the Stripe webhook handler
-- writes here using the service-role key.

-- ── coach_access_log ────────────────────────────────────────────────────────
-- Append-only log of every coach data-access event. The customer-side
-- transparency page reads this; coaches can see their own history.
create table if not exists public.coach_access_log (
  id           uuid primary key default gen_random_uuid(),
  coach_id     uuid not null references public.profiles(id) on delete cascade,
  customer_id  uuid not null references public.profiles(id) on delete cascade,
  action       text not null,
  metadata     jsonb,
  created_at   timestamptz not null default now()
);

create index if not exists coach_access_log_customer_recent_idx
  on public.coach_access_log(customer_id, created_at desc);
create index if not exists coach_access_log_coach_recent_idx
  on public.coach_access_log(coach_id, created_at desc);

alter table public.coach_access_log enable row level security;

drop policy if exists "customer reads own access log"  on public.coach_access_log;
drop policy if exists "coach reads own access log"     on public.coach_access_log;
drop policy if exists "admin reads all access log"     on public.coach_access_log;

create policy "customer reads own access log"
  on public.coach_access_log for select
  using (customer_id = auth.uid());

create policy "coach reads own access log"
  on public.coach_access_log for select
  using (coach_id = auth.uid());

create policy "admin reads all access log"
  on public.coach_access_log for select
  using (public.is_admin());

-- No INSERT / UPDATE / DELETE — writes happen server-side only.
-- DELETE is forbidden entirely (append-only).

-- ── is_coach_of() helper ────────────────────────────────────────────────────
-- Returns true if the calling user (auth.uid()) has an ACTIVE coach connection
-- to the given customer. SECURITY DEFINER so the function can read
-- coach_connections regardless of the caller's RLS context. STABLE so the
-- query planner can cache within a single query.
--
-- NOTE: this is the only path that grants a coach access to a customer's data
-- in the SELECT policies below. is_admin() remains a separate, broader bypass.
create or replace function public.is_coach_of(p_customer_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1
      from public.coach_connections
     where coach_id   = auth.uid()
       and customer_id = p_customer_id
       and status      = 'active'
  );
$$;

-- ── Additive coach-read SELECT policies on owned-data tables ────────────────
-- Each one allows a coach with an active connection to READ the corresponding
-- customer's rows. Existing policies are not touched, so write access remains
-- owner-only (or admin via is_admin()).

drop policy if exists "coach reads connected profile"   on public.profiles;
create policy "coach reads connected profile"
  on public.profiles for select
  using (public.is_coach_of(id));

drop policy if exists "coach reads connected accounts"  on public.accounts;
create policy "coach reads connected accounts"
  on public.accounts for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected categories" on public.categories;
create policy "coach reads connected categories"
  on public.categories for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected transactions" on public.transactions;
create policy "coach reads connected transactions"
  on public.transactions for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected budgets" on public.budgets;
create policy "coach reads connected budgets"
  on public.budgets for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected goals" on public.goals;
create policy "coach reads connected goals"
  on public.goals for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected debts" on public.debts;
create policy "coach reads connected debts"
  on public.debts for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected transaction_splits" on public.transaction_splits;
create policy "coach reads connected transaction_splits"
  on public.transaction_splits for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected net_worth_snapshots" on public.net_worth_snapshots;
create policy "coach reads connected net_worth_snapshots"
  on public.net_worth_snapshots for select
  using (public.is_coach_of(user_id));

drop policy if exists "coach reads connected category_rules" on public.category_rules;
create policy "coach reads connected category_rules"
  on public.category_rules for select
  using (public.is_coach_of(user_id));

-- plaid_items: coach can see institution / status / last_synced metadata but
-- the encrypted access_token_encrypted column is opaque (decryption key is
-- outside the database).
drop policy if exists "coach reads connected plaid_items" on public.plaid_items;
create policy "coach reads connected plaid_items"
  on public.plaid_items for select
  using (public.is_coach_of(user_id));

-- ── generate_coach_code() helper ────────────────────────────────────────────
-- Produces MIC-XXXXXX using the readable alphabet. Used by the backfill
-- below and by app code when promoting a user to coach.
create or replace function public.generate_coach_code()
  returns text
  language plpgsql
  volatile  -- random() is volatile
as $$
declare
  charset constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  -- no 0/1/I/L/O
  code text := '';
  i int;
begin
  for i in 1..6 loop
    code := code || substr(charset, 1 + floor(random() * length(charset))::int, 1);
  end loop;
  return 'MIC-' || code;
end;
$$;

-- ── Backfills ───────────────────────────────────────────────────────────────
-- Run in a single transaction so deploy day is atomic. If any step fails,
-- nothing changes.

-- 1. Migrate legacy 'user' or 'client' role to 'customer'. 'admin' stays as-is.
--    Both legacy values are now valid enum members (added in 0020) so the
--    literals are accepted by the parser even if the live DB only contains
--    one of them.
update public.profiles
   set role = 'customer'
 where role in ('user', 'client');

-- 2. Update default role for new signups.
alter table public.profiles alter column role set default 'customer';

-- 3. Grandfather every existing profile with a permanent legacy_free
--    subscription. Idempotent — only inserts where no row exists yet.
insert into public.subscriptions (user_id, plan, status, created_at)
  select id, 'legacy_free', 'active', now()
    from public.profiles
   where not exists (
     select 1 from public.subscriptions s where s.user_id = profiles.id
   );

-- 4. Generate a coach connection code for every admin (so David has a code
--    immediately) and any pre-existing coach. Customers get null.
--    Collision-safe retry loop bounded to 10 attempts; with ~10^9 combos and
--    one admin, this resolves first try in practice.
do $$
declare
  rec record;
  attempts int;
  candidate text;
begin
  for rec in
    select id from public.profiles
      where role in ('admin', 'coach')
        and coach_connection_code is null
  loop
    attempts := 0;
    loop
      candidate := public.generate_coach_code();
      attempts := attempts + 1;
      begin
        update public.profiles
           set coach_connection_code = candidate
         where id = rec.id;
        exit; -- success
      exception when unique_violation then
        if attempts >= 10 then raise; end if;
        -- else loop and try a new code
      end;
    end loop;
  end loop;
end $$;
