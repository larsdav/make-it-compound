-- ============================================================================
-- 0023_partition_growing_tables.sql — range-partitioned v2 of growing tables
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Creates partitioned versions of the three high-volume tables next to the
-- existing tables. Production cutover from the old table to the new one is
-- DELIBERATELY OUT OF SCOPE for this migration — it requires a maintenance
-- window, data copy, FK reassignment, RLS reattachment, and a coordinated
-- rename. See docs/database-performance.md for the production cutover
-- runbook.
--
-- What's safe to run today, even with existing data:
--   • All three v2 partitioned tables are created
--   • Monthly partitions for the current month + 12 forward are created
--   • A default partition catches anything outside the range
--   • Indexes match the spec (composite on user_id+date desc, etc.)
--   • A SECURITY DEFINER function creates next month's partition; you wire
--     this to pg_cron via the SQL editor (statement below in the trailer).
--
-- What is NOT done automatically:
--   • No data is copied from the old tables to v2
--   • The old tables (transactions, audit_log, webhook_events) are LEFT in
--     place and continue to receive writes from the app until cutover
--   • App code still points at the unpartitioned tables
--
-- This separation means deploying this migration is non-disruptive: nothing
-- changes at the application layer; the v2 tables are ready when you are.
-- ============================================================================

-- ── Helper: build partition name for a given table+date ────────────────────
create or replace function public.partition_name(p_table text, p_date date)
  returns text
  language sql
  immutable
as $$
  select format('%s_%s', p_table, to_char(p_date, 'YYYY_MM'));
$$;

-- ── Helper: create a monthly partition idempotently ────────────────────────
-- Creates `<parent>_YYYY_MM` covering [first-of-month, first-of-next-month).
-- No-op if the partition already exists.
create or replace function public.ensure_monthly_partition(p_parent text, p_month_start date)
  returns text
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_partition text := public.partition_name(p_parent, p_month_start);
  v_next      date := (p_month_start + interval '1 month')::date;
  v_existed   boolean;
begin
  select exists(
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = v_partition
  ) into v_existed;

  if not v_existed then
    execute format(
      'create table public.%I partition of public.%I for values from (%L) to (%L)',
      v_partition, p_parent, p_month_start, v_next
    );
  end if;

  return v_partition;
end;
$$;

-- ── Helper: create the next 13 monthly partitions starting at month-start ──
-- Returns the count of newly-created partitions.
create or replace function public.ensure_monthly_partitions(p_parent text, p_start_month date, p_count int default 13)
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  i int;
  v_count int := 0;
  v_was   boolean;
begin
  for i in 0..(p_count - 1) loop
    -- track whether ensure_monthly_partition actually created vs found.
    select exists(
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = public.partition_name(p_parent, (p_start_month + (i || ' month')::interval)::date)
    ) into v_was;

    perform public.ensure_monthly_partition(
      p_parent,
      (p_start_month + (i || ' month')::interval)::date
    );

    if not v_was then v_count := v_count + 1; end if;
  end loop;

  return v_count;
end;
$$;

-- ── Helper: prime forward partitions for each managed table ────────────────
-- Called by the migration once below, and intended to be called nightly via
-- pg_cron after this migration ships — see trailer for the schedule command.
create or replace function public.maintain_monthly_partitions()
  returns table(parent text, created int)
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_month date := date_trunc('month', now())::date;
begin
  return query
    select t.parent, public.ensure_monthly_partitions(t.parent, v_month, 13)
    from (values
      ('transactions_v2'),
      ('audit_log_v2'),
      ('webhook_events_v2')
    ) as t(parent);
end;
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- transactions_v2 — partitioned by `date` (date column)
-- ────────────────────────────────────────────────────────────────────────────
-- Note: partitioned tables in Postgres require the partition key to be part
-- of the primary key. We compose (id, date) so the partition pruner can
-- still find rows by id within a date-bounded query, and so foreign keys
-- pointing at transactions can reference both columns when needed.
create table if not exists public.transactions_v2 (
  id                    uuid not null default gen_random_uuid(),
  user_id               uuid not null references public.profiles(id) on delete cascade,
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
  primary key (id, date)
) partition by range (date);

-- A default partition guarantees inserts outside the prepared range
-- succeed rather than erroring. Rows landing here should be rare; flag
-- them via the nightly retention job.
create table if not exists public.transactions_v2_default
  partition of public.transactions_v2 default;

-- Composite + supporting indexes per spec. Created on the PARENT — Postgres
-- propagates to all child partitions automatically.
create index if not exists transactions_v2_user_date_idx
  on public.transactions_v2 (user_id, date desc);
create index if not exists transactions_v2_user_category_idx
  on public.transactions_v2 (user_id, category_id);
create index if not exists transactions_v2_account_idx
  on public.transactions_v2 (account_id);
create index if not exists transactions_v2_plaid_idx
  on public.transactions_v2 (plaid_transaction_id)
  where plaid_transaction_id is not null;
-- Unique-when-present on Plaid id (was UNIQUE in the original; partitioned
-- tables can't enforce cross-partition uniqueness, so we approximate with
-- a unique index on the partition key + plaid id).
create unique index if not exists transactions_v2_plaid_unique
  on public.transactions_v2 (plaid_transaction_id, date)
  where plaid_transaction_id is not null;

-- ────────────────────────────────────────────────────────────────────────────
-- audit_log_v2 — partitioned by `created_at` (timestamptz)
-- ────────────────────────────────────────────────────────────────────────────
create table if not exists public.audit_log_v2 (
  id              uuid not null default gen_random_uuid(),
  actor_id        uuid references public.profiles(id) on delete set null,
  action          text not null,
  target_user_id  uuid references public.profiles(id) on delete set null,
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);

create table if not exists public.audit_log_v2_default
  partition of public.audit_log_v2 default;

create index if not exists audit_log_v2_actor_time_idx
  on public.audit_log_v2 (actor_id, created_at desc);
create index if not exists audit_log_v2_target_time_idx
  on public.audit_log_v2 (target_user_id, created_at desc);
create index if not exists audit_log_v2_action_time_idx
  on public.audit_log_v2 (action, created_at desc);

-- ────────────────────────────────────────────────────────────────────────────
-- webhook_events_v2 — partitioned by `received_at` (timestamptz)
-- ────────────────────────────────────────────────────────────────────────────
create table if not exists public.webhook_events_v2 (
  id                  uuid not null default gen_random_uuid(),
  source              text not null,
  payload_hash        text not null,
  webhook_type        text,
  webhook_code        text,
  item_id             text,
  raw_payload         jsonb not null,
  signature_header    text,
  status              webhook_event_status not null default 'received',
  attempts            integer not null default 0,
  last_attempt_at     timestamptz,
  last_error          text,
  received_at         timestamptz not null default now(),
  processed_at        timestamptz,
  primary key (id, received_at)
) partition by range (received_at);

create table if not exists public.webhook_events_v2_default
  partition of public.webhook_events_v2 default;

-- Index on payload_hash (Stripe stores its event id here, Plaid the body
-- hash). Unique with received_at because partitioned uniqueness must
-- include the partition key.
create unique index if not exists webhook_events_v2_payload_hash_unique
  on public.webhook_events_v2 (payload_hash, received_at);
create index if not exists webhook_events_v2_status_time_idx
  on public.webhook_events_v2 (status, received_at desc);
create index if not exists webhook_events_v2_item_idx
  on public.webhook_events_v2 (item_id);

-- ── Bootstrap forward partitions ───────────────────────────────────────────
-- Idempotent; running the migration twice is a no-op.
select public.maintain_monthly_partitions();

-- ════════════════════════════════════════════════════════════════════════════
-- OPERATOR INSTRUCTIONS — to schedule monthly partition rolling:
-- ════════════════════════════════════════════════════════════════════════════
-- Once this migration is applied, run the following in the Supabase SQL
-- editor to schedule a daily run at 03:15 UTC:
--
--   select cron.schedule(
--     'maintain-monthly-partitions',
--     '15 3 * * *',
--     $$select public.maintain_monthly_partitions();$$
--   );
--
-- pg_cron is pre-installed on Supabase but the `cron` schema may not be in
-- search_path by default — qualify it as above.
-- ════════════════════════════════════════════════════════════════════════════
