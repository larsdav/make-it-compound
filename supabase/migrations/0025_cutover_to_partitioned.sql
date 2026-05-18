-- ============================================================================
-- 0025_cutover_to_partitioned.sql — drop legacy tables, promote v2 → canonical
-- ============================================================================
-- ⚠ DESTRUCTIVE — read this whole header before running.
-- ============================================================================
--
-- Replaces the legacy `transactions`, `audit_log`, `webhook_events` tables
-- with the partitioned versions created in 0023. The app code keeps using
-- the canonical names — nothing in `app/`, `lib/`, `components/` needs to
-- change.
--
-- WHAT THIS MIGRATION DOES:
--   1. Drops three foreign keys that pointed at the legacy tables
--      (transaction_splits.transaction_id, transactions_sync_queue.webhook_event_id,
--      failed_webhooks.webhook_event_id). Postgres won't let a partitioned
--      table be the target of a single-column FK — the FK would need to
--      include the partition key. We drop them; integrity is enforced at
--      the app layer instead (writes to these tables are all server-side
--      with explicit user_id checks).
--   2. Drops the three legacy tables with CASCADE. This removes their RLS
--      policies, indexes, triggers, and any remaining dependents.
--   3. Renames `transactions_v2`     → `transactions`,
--               `audit_log_v2`        → `audit_log`,
--               `webhook_events_v2`   → `webhook_events`.
--      Also renames each `*_v2_default` partition and any pre-built
--      monthly partitions (`*_v2_YYYY_MM` → `*_YYYY_MM`).
--   4. Re-enables RLS on the renamed tables and recreates every policy
--      that was on the legacy tables — same names, same effects:
--        • transactions: owner+admin read, owner write, coach reads-connected
--        • audit_log:    admin reads, authenticated inserts (append-only)
--        • webhook_events: admin reads
--   5. Updates the SQL helpers in 0023/0024 that referenced `_v2` names so
--      they keep working against the renamed tables.
--   6. Re-adds the renamed tables to the `supabase_realtime` publication
--      (the rename should preserve the publication entry, but we re-add
--      defensively).
--
-- WHAT THIS MIGRATION DOES NOT DO:
--   • It does NOT copy data from the legacy tables to the new ones.
--     The user instructed "delete the old" — we drop, not migrate. Run
--     this only when the legacy tables are empty (e.g. pre-launch) or
--     when you're prepared to lose their contents.
--
-- IDEMPOTENCY:
--   This migration is NOT idempotent. After it runs once, the legacy
--   names ARE the partitioned tables. Running it a second time will fail
--   on the `drop table transactions_v2` step (table doesn't exist) and
--   the rename will fail too. That's intentional — guarding the rename
--   would add complexity without benefit, and migrations are versioned.
-- ============================================================================

-- ── Step 1: drop FKs that target legacy tables ──────────────────────────────
do $$ begin
  alter table public.transaction_splits drop constraint if exists transaction_splits_transaction_id_fkey;
exception when undefined_object then null; end $$;

do $$ begin
  alter table public.transactions_sync_queue drop constraint if exists transactions_sync_queue_webhook_event_id_fkey;
exception when undefined_object then null; end $$;

do $$ begin
  alter table public.failed_webhooks drop constraint if exists failed_webhooks_webhook_event_id_fkey;
exception when undefined_object then null; end $$;

-- ── Step 2: drop the legacy tables ──────────────────────────────────────────
-- CASCADE removes their policies, indexes, triggers, sequences, and any
-- remaining foreign-key referees.
drop table if exists public.transactions    cascade;
drop table if exists public.audit_log       cascade;
drop table if exists public.webhook_events  cascade;

-- ── Step 3: promote v2 tables to canonical names ────────────────────────────
-- Renames cascade to the partitions automatically: the parent table's name
-- changes but the partitions retain their `<parent>_YYYY_MM` schema. We
-- rename each partition explicitly so the names match the new parent.

alter table public.transactions_v2          rename to transactions;
alter table public.transactions_v2_default  rename to transactions_default;

alter table public.audit_log_v2             rename to audit_log;
alter table public.audit_log_v2_default     rename to audit_log_default;

alter table public.webhook_events_v2        rename to webhook_events;
alter table public.webhook_events_v2_default rename to webhook_events_default;

-- Rename pre-existing monthly partitions (created by maintain_monthly_partitions
-- in 0023). Loop over every partition whose name still has the _v2_ prefix.
do $$
declare
  rec record;
  new_name text;
begin
  for rec in
    select n.nspname as schema_name, c.relname as table_name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname ~ '^(transactions|audit_log|webhook_events)_v2_\d{4}_\d{2}$'
  loop
    new_name := replace(rec.table_name, '_v2_', '_');
    execute format('alter table public.%I rename to %I', rec.table_name, new_name);
  end loop;
end $$;

-- ── Step 4: re-enable RLS and recreate policies on the renamed tables ───────

-- transactions ─────────────────────────────────────────────────────────────
alter table public.transactions enable row level security;

drop policy if exists "transactions owner or admin read" on public.transactions;
create policy "transactions owner or admin read"
  on public.transactions for select
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "transactions owner write" on public.transactions;
create policy "transactions owner write"
  on public.transactions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Coach-read policy from 0021 — coach with active connection can SELECT.
drop policy if exists "coach reads connected transactions" on public.transactions;
create policy "coach reads connected transactions"
  on public.transactions for select
  using (public.is_coach_of(user_id));

drop trigger if exists transactions_updated_at on public.transactions;
create trigger transactions_updated_at
  before update on public.transactions
  for each row execute function public.tg_set_updated_at();

-- audit_log ────────────────────────────────────────────────────────────────
alter table public.audit_log enable row level security;

drop policy if exists "admins can read audit log" on public.audit_log;
create policy "admins can read audit log"
  on public.audit_log for select
  using (public.is_admin());

drop policy if exists "authenticated can insert" on public.audit_log;
create policy "authenticated can insert"
  on public.audit_log for insert
  with check (auth.uid() is not null);

-- webhook_events ───────────────────────────────────────────────────────────
alter table public.webhook_events enable row level security;

drop policy if exists "admins can read webhook events" on public.webhook_events;
create policy "admins can read webhook events"
  on public.webhook_events for select
  using (public.is_admin());

-- Note: webhook_events has no insert policy — only service-role writes.

-- ── Step 5: update SQL helpers from 0023/0024 to use canonical names ────────

-- maintain_monthly_partitions() referenced _v2 names — point it at the
-- new canonical names.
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
      ('transactions'),
      ('audit_log'),
      ('webhook_events')
    ) as t(parent);
end;
$$;

-- archive_old_transactions previously selected from transactions_v2.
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
    delete from public.transactions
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

-- archive_old_audit_log previously selected from audit_log_v2.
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
    delete from public.audit_log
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

-- purge_processed_webhooks previously selected from webhook_events_v2.
create or replace function public.purge_processed_webhooks(p_older_than interval default '90 days')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.webhook_events
  where status = 'processed'
    and received_at < (now() - p_older_than);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- flag_old_unprocessed_webhooks previously selected from webhook_events_v2.
create or replace function public.flag_old_unprocessed_webhooks(p_older_than interval default '90 days')
  returns int
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count int;
begin
  update public.webhook_events
  set flagged_for_review_at = now()
  where status in ('failed', 'dead_letter', 'received')
    and received_at < (now() - p_older_than)
    and flagged_for_review_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── Step 6: re-add to supabase_realtime publication ─────────────────────────
-- Postgres tracks publication membership by table OID, so the rename in
-- step 3 should have preserved it. We re-add defensively in case the
-- publication tracked by name in any environment.
do $$ begin
  alter publication supabase_realtime add table public.transactions;
exception when duplicate_object then null; end $$;

-- audit_log and webhook_events are deliberately NOT in the publication
-- (per the database-performance audit). Leave them out.

-- ════════════════════════════════════════════════════════════════════════════
-- POST-MIGRATION CHECKS — run in the SQL editor and verify:
-- ════════════════════════════════════════════════════════════════════════════
--
--   -- Canonical names exist, _v2 do not
--   select tablename from pg_tables
--   where schemaname = 'public'
--     and tablename in ('transactions', 'audit_log', 'webhook_events',
--                       'transactions_v2', 'audit_log_v2', 'webhook_events_v2');
--
--   -- Confirm RLS enabled
--   select tablename, rowsecurity from pg_tables
--   where schemaname = 'public'
--     and tablename in ('transactions', 'audit_log', 'webhook_events');
--
--   -- Confirm partitions exist
--   select tablename from pg_tables
--   where schemaname = 'public'
--     and tablename ~ '^(transactions|audit_log|webhook_events)_(\d{4}_\d{2}|default)$'
--   order by tablename;
--
--   -- Realtime publication membership
--   select tablename from pg_publication_tables
--   where pubname = 'supabase_realtime' order by tablename;
--   -- expect: transactions, accounts, plaid_items, transactions_sync_queue,
--   --         subscriptions, coach_access_log. NO audit_log / webhook_events.
-- ════════════════════════════════════════════════════════════════════════════
