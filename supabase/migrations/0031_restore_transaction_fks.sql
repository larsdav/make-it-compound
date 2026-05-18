-- ============================================================================
-- 0031_restore_transaction_fks.sql — restore FKs lost during partition cutover
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- BUG FIX. Migration 0023 created `transactions_v2` as a partitioned table
-- without the FK references on `account_id` / `category_id` that the
-- original `transactions` table had. Migration 0025 renamed `_v2` →
-- `transactions` without restoring them.
--
-- Effect on the running app: PostgREST resolves embedded resources via
-- foreign keys. Queries like
--
--     supabase
--       .from("transactions")
--       .select("…, categories(name, …), accounts(name, mask)")
--
-- fail with "Could not find a relationship between 'transactions' and
-- 'categories'" — and the page's `txnResult.data ?? []` quietly swallows
-- the error, so the user sees an empty transaction history even after
-- successfully inserting rows.
--
-- Postgres doesn't yet support `NOT VALID` foreign keys on partitioned
-- tables, so we have to clean orphans before adding the constraint:
--
--   • Orphan transactions whose `account_id` points at a now-deleted
--     account → cascade-delete them. The user already deleted that
--     account; the cascade should have fired but couldn't because no FK
--     existed. Deleting them now mirrors the intended semantics.
--
--   • Orphan transactions whose `category_id` points at a now-deleted
--     category → null the column. We don't lose the transaction; the row
--     just becomes "uncategorized", matching the on-delete behaviour the
--     FK is about to enforce going forward.
-- ============================================================================

-- ── Cleanup: account_id orphans → delete (matches on-delete cascade) ────────
delete from public.transactions t
 where not exists (
   select 1 from public.accounts a where a.id = t.account_id
 );

delete from public.transactions_archive t
 where not exists (
   select 1 from public.accounts a where a.id = t.account_id
 );

-- ── Cleanup: category_id orphans → null (matches on-delete set null) ────────
update public.transactions
   set category_id = null
 where category_id is not null
   and not exists (
     select 1 from public.categories c where c.id = transactions.category_id
   );

update public.transactions_archive
   set category_id = null
 where category_id is not null
   and not exists (
     select 1 from public.categories c where c.id = transactions_archive.category_id
   );

-- ── transactions.account_id → accounts.id ───────────────────────────────────
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.transactions'::regclass
       and conname  = 'transactions_account_id_fkey'
  ) then
    alter table public.transactions
      add constraint transactions_account_id_fkey
      foreign key (account_id) references public.accounts(id) on delete cascade;
  end if;
end $$;

-- ── transactions.category_id → categories.id ────────────────────────────────
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.transactions'::regclass
       and conname  = 'transactions_category_id_fkey'
  ) then
    alter table public.transactions
      add constraint transactions_category_id_fkey
      foreign key (category_id) references public.categories(id) on delete set null;
  end if;
end $$;

-- ── transactions_archive — same partitioned shape, same missing FKs ────────
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.transactions_archive'::regclass
       and conname  = 'transactions_archive_account_id_fkey'
  ) then
    alter table public.transactions_archive
      add constraint transactions_archive_account_id_fkey
      foreign key (account_id) references public.accounts(id) on delete cascade;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.transactions_archive'::regclass
       and conname  = 'transactions_archive_category_id_fkey'
  ) then
    alter table public.transactions_archive
      add constraint transactions_archive_category_id_fkey
      foreign key (category_id) references public.categories(id) on delete set null;
  end if;
end $$;

-- Refresh PostgREST so the new relations show up immediately without a
-- Supabase project restart.
notify pgrst, 'reload schema';
