-- ============================================================================
-- 0027_cost_monitoring_and_flags.sql
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Adds the tables, indexes, and helper functions backing:
--   • Admin cost dashboard (DB size, email-send counters, items-per-user)
--   • Automated cost-threshold alerts (one-shot tripwires)
--   • Plaid orphaned-item detection (cancelled subscription with live Items)
--   • Server-side feature flags with admin toggles
--
-- All tables are admin-only (no end-user access). RLS is enabled and the only
-- policies grant the service-role-via-is_admin() the ability to read/write.
-- ============================================================================

-- ── feature_flags ───────────────────────────────────────────────────────────
-- Key/value table of toggles read at request time by lib/features.
-- 5-minute in-memory cache means a flag change propagates within 5 minutes
-- without a deploy. Keep payloads tiny — flags are NOT a config store.
create table if not exists public.feature_flags (
  key                  text primary key,
  enabled              boolean not null default false,
  description          text,
  enabled_for_user_ids uuid[] not null default '{}'::uuid[],
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

drop trigger if exists feature_flags_set_updated_at on public.feature_flags;
create trigger feature_flags_set_updated_at
  before update on public.feature_flags
  for each row execute function public.tg_set_updated_at();

alter table public.feature_flags enable row level security;

-- Drop any old policies to make this migration re-runnable.
drop policy if exists feature_flags_admin_read on public.feature_flags;
drop policy if exists feature_flags_admin_write on public.feature_flags;

create policy feature_flags_admin_read on public.feature_flags
  for select using (public.is_admin());

create policy feature_flags_admin_write on public.feature_flags
  for all using (public.is_admin()) with check (public.is_admin());

comment on table public.feature_flags is
  'Admin-managed runtime feature toggles. Read at request time by lib/features.ts with a 5-minute in-process cache.';

-- ── plaid_orphaned_items ────────────────────────────────────────────────────
-- Append-only record of Plaid Items belonging to users whose subscription is
-- cancelled. Detection is automatic; revocation is manual — we never auto-
-- revoke because the user may resubscribe.
create table if not exists public.plaid_orphaned_items (
  id                     uuid primary key default gen_random_uuid(),
  plaid_item_id          uuid not null references public.plaid_items(id) on delete cascade,
  user_id                uuid not null references public.profiles(id) on delete cascade,
  detected_at            timestamptz not null default now(),
  subscription_status    public.subscription_status,
  resolved_at            timestamptz,
  resolution             text,
  constraint plaid_orphaned_items_unique unique (plaid_item_id, detected_at)
);

create index if not exists plaid_orphaned_items_unresolved_idx
  on public.plaid_orphaned_items(detected_at desc)
  where resolved_at is null;

alter table public.plaid_orphaned_items enable row level security;

drop policy if exists plaid_orphaned_items_admin_read on public.plaid_orphaned_items;
drop policy if exists plaid_orphaned_items_admin_write on public.plaid_orphaned_items;

create policy plaid_orphaned_items_admin_read on public.plaid_orphaned_items
  for select using (public.is_admin());

create policy plaid_orphaned_items_admin_write on public.plaid_orphaned_items
  for all using (public.is_admin()) with check (public.is_admin());

comment on table public.plaid_orphaned_items is
  'Plaid Items whose owning user has a cancelled subscription. Populated daily; revocation is manual to avoid accidental data loss.';

-- ── cost_alert_history ─────────────────────────────────────────────────────
-- One-shot tripwire log. Each `(metric, threshold)` may only fire once per
-- month — so e.g. "Plaid items crossed 500" emails admin exactly once even
-- if the daily cron sees the count for 30 consecutive days.
create table if not exists public.cost_alert_history (
  id           uuid primary key default gen_random_uuid(),
  metric       text not null,
  threshold    numeric not null,
  observed     numeric not null,
  period_month text not null,  -- e.g. '2026-05' — alert dedup key
  fired_at     timestamptz not null default now(),
  constraint cost_alert_history_unique unique (metric, threshold, period_month)
);

create index if not exists cost_alert_history_recent_idx
  on public.cost_alert_history(fired_at desc);

alter table public.cost_alert_history enable row level security;

drop policy if exists cost_alert_history_admin_read on public.cost_alert_history;
drop policy if exists cost_alert_history_admin_write on public.cost_alert_history;

create policy cost_alert_history_admin_read on public.cost_alert_history
  for select using (public.is_admin());

create policy cost_alert_history_admin_write on public.cost_alert_history
  for all using (public.is_admin()) with check (public.is_admin());

comment on table public.cost_alert_history is
  'One-row-per-(metric, threshold, month) dedup ledger for cost-threshold email alerts.';

-- ── email_send_counters ────────────────────────────────────────────────────
-- Lightweight counter incremented from lib/email.ts after each successful
-- send. One row per YYYY-MM bucket; the admin dashboard reads the current
-- month to compare against the configured plan limit.
--
-- We track this ourselves because Resend's API doesn't expose remaining
-- quota at request time. Drift from Resend's authoritative count is fine —
-- this is for "approaching limit?" alerting, not billing.
create table if not exists public.email_send_counters (
  period_month text primary key,  -- 'YYYY-MM'
  count        bigint not null default 0,
  updated_at   timestamptz not null default now()
);

alter table public.email_send_counters enable row level security;

drop policy if exists email_send_counters_admin_read  on public.email_send_counters;
drop policy if exists email_send_counters_admin_write on public.email_send_counters;

create policy email_send_counters_admin_read on public.email_send_counters
  for select using (public.is_admin());

create policy email_send_counters_admin_write on public.email_send_counters
  for all using (public.is_admin()) with check (public.is_admin());

-- Atomic incrementer — callers don't need to handle the upsert race.
create or replace function public.bump_email_send_counter(p_month text, p_n int default 1)
  returns void
  language sql
  security definer
  set search_path = public
as $$
  insert into public.email_send_counters (period_month, count, updated_at)
       values (p_month, p_n, now())
  on conflict (period_month) do update
        set count      = email_send_counters.count + excluded.count,
            updated_at = now();
$$;

-- ── detect_plaid_orphans ────────────────────────────────────────────────────
-- Returns plaid_items whose user has a cancelled subscription AND a
-- non-disconnected Item. Inserts a fresh row in plaid_orphaned_items for
-- each unresolved one (idempotent on the unique constraint of detection day).
create or replace function public.detect_plaid_orphans()
  returns table (
    plaid_item_id       uuid,
    user_id             uuid,
    subscription_status public.subscription_status
  )
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  return query
  with orphans as (
    select pi.id   as plaid_item_id,
           pi.user_id,
           s.status as subscription_status
      from public.plaid_items pi
      join public.subscriptions s on s.user_id = pi.user_id
     where pi.status <> 'disconnected'
       and s.status = 'cancelled'
  ),
  -- Insert rows we don't already have an unresolved record for today.
  ins as (
    insert into public.plaid_orphaned_items (plaid_item_id, user_id, subscription_status, detected_at)
    select o.plaid_item_id, o.user_id, o.subscription_status, date_trunc('day', now())
      from orphans o
      left join public.plaid_orphaned_items existing
             on existing.plaid_item_id = o.plaid_item_id
            and existing.resolved_at is null
            and existing.detected_at >= date_trunc('day', now())
     where existing.id is null
    returning plaid_item_id, user_id, subscription_status
  )
  select * from orphans;
end;
$$;

-- ── users_over_item_threshold ──────────────────────────────────────────────
-- Returns users with more than `p_threshold` active Plaid Items — an outlier
-- signal that the cost alerter flags for manual review.
create or replace function public.users_over_item_threshold(p_threshold int default 5)
  returns table (
    user_id     uuid,
    items_count bigint
  )
  language sql
  security definer
  set search_path = public
as $$
  select user_id, count(*) as items_count
    from public.plaid_items
   where status <> 'disconnected'
   group by user_id
  having count(*) > p_threshold
   order by count(*) desc;
$$;

-- ── db_size_bytes ──────────────────────────────────────────────────────────
-- Wrapper around pg_database_size so the app can query the current DB size
-- through the same client without needing direct pg_catalog access.
create or replace function public.db_size_bytes()
  returns bigint
  language sql
  security definer
  set search_path = public
as $$
  select pg_database_size(current_database())::bigint;
$$;

-- ── Seed flags ─────────────────────────────────────────────────────────────
-- A handful of flags that currently exist as hardcoded toggles around the
-- codebase. The app reads them through lib/features and falls back to the
-- previous static default if the row is absent.
insert into public.feature_flags (key, enabled, description) values
  ('recurring_merchant_detection', false, 'Enable automatic recurring-merchant detection and the "Make recurring" UI on the transactions page.'),
  ('coaching_notes_admin_export',  false, 'Allow exporting decrypted coaching notes from the admin UI (use sparingly — audit-logged).'),
  ('manual_balance_refresh',       true,  'Show the on-demand "Refresh balance" button on the accounts page.'),
  ('plaid_orphan_alerts',          true,  'Send the daily admin email summary of orphaned Plaid Items.')
on conflict (key) do nothing;
