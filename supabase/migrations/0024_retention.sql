-- ============================================================================
-- 0024_retention.sql — archive tables + SQL helpers for nightly retention
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Companion to 0023. Creates:
--
--   transactions_archive   identical schema to transactions_v2 (also partitioned
--                          by date so archived rows still benefit from pruning)
--
--   audit_log_archive      identical to audit_log_v2 (partitioned by created_at)
--
--   retention SQL helpers:
--     archive_old_transactions(older_than interval)  → rows moved
--     archive_old_audit_log(older_than interval)     → rows moved
--     delete_old_audit_archive(older_than interval)  → rows deleted
--     purge_processed_webhooks(older_than interval)  → rows deleted
--     flag_old_unprocessed_webhooks(older_than)      → rows flagged
--     run_retention()                                → orchestrates all
--
-- These run against the v2 tables. App code still writes to the legacy
-- tables until cutover — at that point the same helpers will start moving
-- real data.
-- ============================================================================

-- ── transactions_archive ────────────────────────────────────────────────────
create table if not exists public.transactions_archive (
  id                    uuid not null default gen_random_uuid(),
  user_id               uuid not null,
  account_id            uuid not null,
  category_id           uuid,
  date                  date not null,
  amount_cents          bigint not null,
  merchant_name         text,
  name                  text not null,
  pending               boolean not null default false,
  notes                 text,
  plaid_transaction_id  text,
  is_manual             boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  archived_at           timestamptz not null default now(),
  primary key (id, date)
) partition by range (date);

create table if not exists public.transactions_archive_default
  partition of public.transactions_archive default;

create index if not exists transactions_archive_user_date_idx
  on public.transactions_archive (user_id, date desc);

alter table public.transactions_archive enable row level security;

drop policy if exists "owner reads own archived transactions" on public.transactions_archive;
create policy "owner reads own archived transactions"
  on public.transactions_archive for select
  using (user_id = auth.uid() or public.is_admin());

-- ── audit_log_archive ───────────────────────────────────────────────────────
create table if not exists public.audit_log_archive (
  id              uuid not null default gen_random_uuid(),
  actor_id        uuid,
  action          text not null,
  target_user_id  uuid,
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null,
  archived_at     timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);

create table if not exists public.audit_log_archive_default
  partition of public.audit_log_archive default;

create index if not exists audit_log_archive_created_idx
  on public.audit_log_archive (created_at desc);

alter table public.audit_log_archive enable row level security;
drop policy if exists "admins read audit archive" on public.audit_log_archive;
create policy "admins read audit archive"
  on public.audit_log_archive for select
  using (public.is_admin());

-- ── webhook_events flag column for stuck failures ──────────────────────────
-- Adds a flag column to the live webhook_events table so the retention job
-- can mark failed/unprocessed webhooks for manual review instead of deleting
-- them. Idempotent — uses if-not-exists semantics.
alter table public.webhook_events
  add column if not exists flagged_for_review_at timestamptz;

create index if not exists webhook_events_flagged_idx
  on public.webhook_events (flagged_for_review_at)
  where flagged_for_review_at is not null;

-- Same column on v2.
alter table public.webhook_events_v2
  add column if not exists flagged_for_review_at timestamptz;

create index if not exists webhook_events_v2_flagged_idx
  on public.webhook_events_v2 (flagged_for_review_at)
  where flagged_for_review_at is not null;

-- ── archive_old_transactions ────────────────────────────────────────────────
-- Moves rows with date < now() - older_than from transactions_v2 to
-- transactions_archive. Idempotent — re-running just moves whatever is now
-- old enough.
create or replace function public.archive_old_transactions(p_older_than interval default '24 months')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  with moved as (
    delete from public.transactions_v2
    where date < (current_date - p_older_than)
    returning *
  )
  insert into public.transactions_archive (
    id, user_id, account_id, category_id, date, amount_cents,
    merchant_name, name, pending, notes, plaid_transaction_id, is_manual,
    created_at, updated_at
  )
  select
    id, user_id, account_id, category_id, date, amount_cents,
    merchant_name, name, pending, notes, plaid_transaction_id, is_manual,
    created_at, updated_at
  from moved;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── archive_old_audit_log ───────────────────────────────────────────────────
create or replace function public.archive_old_audit_log(p_older_than interval default '90 days')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  with moved as (
    delete from public.audit_log_v2
    where created_at < (now() - p_older_than)
    returning *
  )
  insert into public.audit_log_archive (id, actor_id, action, target_user_id, metadata, created_at)
  select id, actor_id, action, target_user_id, metadata, created_at
  from moved;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── delete_old_audit_archive ────────────────────────────────────────────────
-- Hard-delete audit archive older than 7 years. Compliance threshold.
create or replace function public.delete_old_audit_archive(p_older_than interval default '7 years')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.audit_log_archive
  where created_at < (now() - p_older_than);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── purge_processed_webhooks ────────────────────────────────────────────────
-- Hard-delete webhook_events_v2 where status='processed' and older than the
-- threshold. Failed/dead-letter/received rows are LEFT IN PLACE and flagged
-- for manual review instead — see flag_old_unprocessed_webhooks below.
create or replace function public.purge_processed_webhooks(p_older_than interval default '90 days')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.webhook_events_v2
  where status = 'processed'
    and received_at < (now() - p_older_than);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── flag_old_unprocessed_webhooks ───────────────────────────────────────────
-- Marks failed/dead-letter/stale-received webhooks that are old enough to
-- need attention. Idempotent — re-flagging is a no-op.
create or replace function public.flag_old_unprocessed_webhooks(p_older_than interval default '90 days')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  update public.webhook_events_v2
  set flagged_for_review_at = now()
  where status in ('failed', 'dead_letter', 'received')
    and received_at < (now() - p_older_than)
    and flagged_for_review_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── run_retention ───────────────────────────────────────────────────────────
-- Orchestrator. Returns a row per task with the count of rows it touched.
-- Edge function calls this once a night.
create or replace function public.run_retention()
  returns table(task text, rows_affected int)
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  return query
    select 'archive_old_transactions'::text,        public.archive_old_transactions('24 months')
  union all
    select 'archive_old_audit_log'::text,           public.archive_old_audit_log('90 days')
  union all
    select 'delete_old_audit_archive'::text,        public.delete_old_audit_archive('7 years')
  union all
    select 'purge_processed_webhooks'::text,        public.purge_processed_webhooks('90 days')
  union all
    select 'flag_old_unprocessed_webhooks'::text,   public.flag_old_unprocessed_webhooks('90 days');
end;
$$;

-- ════════════════════════════════════════════════════════════════════════════
-- OPERATOR INSTRUCTIONS — to schedule nightly retention:
-- ════════════════════════════════════════════════════════════════════════════
-- Option A: Supabase Edge Function (recommended). See
-- supabase/functions/nightly-retention/index.ts. Schedule it via the
-- Supabase Dashboard or wrangler.
--
-- Option B: pg_cron. In the Supabase SQL editor:
--
--   select cron.schedule(
--     'nightly-retention',
--     '30 3 * * *',          -- 03:30 UTC, just after partition maintenance
--     $$select * from public.run_retention();$$
--   );
-- ════════════════════════════════════════════════════════════════════════════
