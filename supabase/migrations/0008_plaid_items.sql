-- ============================================================================
-- 0008_plaid_items.sql — Plaid Link items + encrypted access tokens
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- One row per linked bank login. Each item can own many accounts.
-- Access tokens are encrypted at rest via pgcrypto symmetric encryption.
-- The encryption key lives outside this database — see lib/encryption.ts in
-- the app for read/write helpers. NEVER decrypt in a query that returns to
-- the client; decrypt only inside server-side route handlers.
--
-- Status values track the Plaid item lifecycle:
--   'active'         — sync running fine
--   'needs_reauth'   — user must re-link (Plaid ITEM_LOGIN_REQUIRED)
--   'disconnected'   — user removed item; row kept for audit
-- ============================================================================

-- Encryption support (idempotent).
create extension if not exists pgcrypto;

-- ── Enum for plaid_items.status ─────────────────────────────────────────────
do $$ begin
  create type plaid_item_status as enum ('active', 'needs_reauth', 'disconnected');
exception when duplicate_object then null; end $$;

-- ── plaid_items table ──────────────────────────────────────────────────────
create table if not exists public.plaid_items (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references public.profiles(id) on delete cascade,
  item_id                 text not null unique,             -- Plaid's identifier
  access_token_encrypted  bytea not null,                   -- pgp_sym_encrypt output
  institution_id          text,
  institution_name        text,
  cursor                  text,                             -- transactions/sync cursor
  status                  plaid_item_status not null default 'active',
  last_synced_at          timestamptz,
  last_error              text,                             -- last sync error message, if any
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index if not exists plaid_items_user_idx       on public.plaid_items(user_id);
create index if not exists plaid_items_status_idx     on public.plaid_items(status);

-- updated_at trigger
drop trigger if exists set_updated_at on public.plaid_items;
create trigger set_updated_at
  before update on public.plaid_items
  for each row execute function public.tg_set_updated_at();

-- ── Backfill FK from accounts.plaid_item_id ─────────────────────────────────
-- The 0002 migration created accounts.plaid_item_id without an FK, deferring
-- it to "when plaid_items exists." That moment is now.
do $$ begin
  alter table public.accounts
    add constraint accounts_plaid_item_fk
    foreign key (plaid_item_id)
    references public.plaid_items(id)
    on delete set null;
exception when duplicate_object then null; end $$;

-- ── RLS ─────────────────────────────────────────────────────────────────────
alter table public.plaid_items enable row level security;

drop policy if exists "owner or admin can read"   on public.plaid_items;
drop policy if exists "owner can insert"          on public.plaid_items;
drop policy if exists "owner can update"          on public.plaid_items;
drop policy if exists "owner can delete"          on public.plaid_items;

create policy "owner or admin can read"
  on public.plaid_items
  for select
  using (user_id = auth.uid() or public.is_admin());

create policy "owner can insert"
  on public.plaid_items
  for insert
  with check (user_id = auth.uid());

create policy "owner can update"
  on public.plaid_items
  for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "owner can delete"
  on public.plaid_items
  for delete
  using (user_id = auth.uid());
