-- ============================================================================
-- 0026_plaid_cost_optimization.sql — balance cache + Item health monitoring
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Adds the columns and helpers needed by the Plaid cost-optimisation work:
--
--   accounts.balance_updated_at      — when the cached balance was last
--                                      written from Plaid. UI reads from
--                                      the cached cents columns; a manual
--                                      Refresh button is the only path
--                                      that hits Plaid in real time.
--
--   plaid_items.last_error_at        — when the most recent error landed.
--                                      Lets the stale-error helper find
--                                      items that have been broken too
--                                      long.
--
--   plaid_items.requires_reauth_at   — set when an ITEM_LOGIN_REQUIRED
--                                      webhook flips status to
--                                      'needs_reauth'. Separated from
--                                      last_error_at so the banner can
--                                      show "since X" without confusion.
--
--   find_stale_error_items(interval) — returns plaid_items with
--                                      status='needs_reauth' or recent
--                                      errors older than the threshold.
--                                      Called by the nightly retention
--                                      Edge Function.
--
-- The `plaid_item_status` enum already has 'active' / 'needs_reauth' /
-- 'disconnected' (migration 0008); no change needed.
-- ============================================================================

alter table public.accounts
  add column if not exists balance_updated_at timestamptz;

-- Backfill: any existing account row with a balance is treated as freshly
-- cached at first deploy, so the UI doesn't show "never updated" forever.
update public.accounts
   set balance_updated_at = coalesce(balance_updated_at, updated_at, now())
 where current_balance_cents is not null;

create index if not exists accounts_balance_updated_idx
  on public.accounts(balance_updated_at);

-- ── plaid_items error monitoring ────────────────────────────────────────────
alter table public.plaid_items
  add column if not exists last_error_at      timestamptz,
  add column if not exists requires_reauth_at timestamptz;

create index if not exists plaid_items_needs_reauth_idx
  on public.plaid_items(user_id)
  where status = 'needs_reauth';

create index if not exists plaid_items_stale_error_idx
  on public.plaid_items(last_error_at)
  where last_error_at is not null and status <> 'active';

-- ── find_stale_error_items ─────────────────────────────────────────────────
-- Returns Items in an error state for longer than the threshold. The
-- nightly retention job logs these for manual review — we never auto-revoke
-- a broken Item because the user may still come back and re-auth.
create or replace function public.find_stale_error_items(p_older_than interval default '30 days')
  returns table (
    item_id        text,
    user_id        uuid,
    status         plaid_item_status,
    last_error     text,
    last_error_at  timestamptz,
    days_stale     int
  )
  language sql
  security definer
  set search_path = public
as $$
  select
    p.item_id,
    p.user_id,
    p.status,
    p.last_error,
    p.last_error_at,
    extract(day from (now() - p.last_error_at))::int as days_stale
  from public.plaid_items p
  where p.status in ('needs_reauth')
    and p.last_error_at is not null
    and p.last_error_at < (now() - p_older_than)
  order by p.last_error_at asc;
$$;
