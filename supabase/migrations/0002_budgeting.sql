-- ============================================================================
-- 0002_budgeting.sql — accounts, transactions, categories, budgets, goals, debts
-- ============================================================================
-- Run in Supabase SQL Editor after 0001_init.sql
-- IDEMPOTENT: safe to re-run
-- ============================================================================

-- ── Enums ───────────────────────────────────────────────────────────────────

do $$ begin
  create type account_type as enum ('depository', 'credit', 'loan', 'investment', 'other');
exception when duplicate_object then null; end $$;

do $$ begin
  create type account_subtype as enum (
    'checking', 'savings', 'credit card', 'auto', 'mortgage',
    'student', 'home equity', 'money market', 'cd', 'other'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type goal_type as enum ('savings', 'emergency_fund', 'sinking_fund', 'debt_payoff');
exception when duplicate_object then null; end $$;

do $$ begin
  create type goal_status as enum ('active', 'completed', 'paused');
exception when duplicate_object then null; end $$;

do $$ begin
  create type debt_type as enum ('credit_card', 'student_loan', 'auto', 'mortgage', 'personal', 'medical', 'other');
exception when duplicate_object then null; end $$;

do $$ begin
  create type payoff_strategy as enum ('avalanche', 'snowball');
exception when duplicate_object then null; end $$;

-- ============================================================================
-- accounts — bank/credit accounts (manual or Plaid-linked)
-- ============================================================================
create table if not exists public.accounts (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references public.profiles(id) on delete cascade,
  name                    text not null,
  mask                    text,                        -- last 4 digits
  type                    account_type not null default 'depository',
  subtype                 account_subtype not null default 'checking',
  institution_name        text,
  institution_id          text,
  current_balance_cents   bigint not null default 0,
  available_balance_cents bigint,
  is_manual               boolean not null default true,  -- false when Plaid-linked
  plaid_account_id        text unique,                 -- null until Plaid wired up
  plaid_item_id           uuid,                        -- FK added when plaid_items table exists
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index if not exists accounts_user_idx on public.accounts(user_id);

-- ============================================================================
-- categories — per-user spending categories (hierarchical)
-- ============================================================================
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  name        text not null,
  parent_id   uuid references public.categories(id) on delete set null,
  icon        text,
  color       text,
  is_income   boolean not null default false,
  is_archived boolean not null default false,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now()
);

create index if not exists categories_user_idx on public.categories(user_id);

-- ============================================================================
-- transactions
-- ============================================================================
create table if not exists public.transactions (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references public.profiles(id) on delete cascade,
  account_id            uuid not null references public.accounts(id) on delete cascade,
  category_id           uuid references public.categories(id) on delete set null,
  date                  date not null,
  amount_cents          bigint not null,  -- positive = expense, negative = income
  merchant_name         text,
  name                  text not null,
  pending               boolean not null default false,
  notes                 text,
  plaid_transaction_id  text unique,      -- null until Plaid wired up
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists transactions_user_date_idx on public.transactions(user_id, date desc);
create index if not exists transactions_account_idx on public.transactions(account_id);
create index if not exists transactions_category_idx on public.transactions(category_id);

-- ============================================================================
-- budgets — monthly spending targets per category
-- ============================================================================
create table if not exists public.budgets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  month       date not null,  -- always first of month: 2025-05-01
  amount_cents bigint not null default 0,
  rollover    boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, category_id, month)
);

create index if not exists budgets_user_month_idx on public.budgets(user_id, month desc);

-- ============================================================================
-- goals — savings goals and sinking funds
-- ============================================================================
create table if not exists public.goals (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references public.profiles(id) on delete cascade,
  account_id            uuid references public.accounts(id) on delete set null,
  name                  text not null,
  type                  goal_type not null default 'savings',
  target_amount_cents   bigint not null,
  current_amount_cents  bigint not null default 0,
  target_date           date,
  status                goal_status not null default 'active',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists goals_user_idx on public.goals(user_id);

-- ============================================================================
-- debts — credit cards, loans, etc.
-- ============================================================================
create table if not exists public.debts (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references public.profiles(id) on delete cascade,
  account_id              uuid references public.accounts(id) on delete set null,
  name                    text not null,
  type                    debt_type not null default 'credit_card',
  balance_cents           bigint not null,
  original_balance_cents  bigint not null,
  apr_basis_points        int not null default 0,  -- 1999 = 19.99%
  min_payment_cents       bigint not null default 0,
  payoff_strategy         payoff_strategy not null default 'avalanche',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index if not exists debts_user_idx on public.debts(user_id);

-- ============================================================================
-- RLS — all tables follow the same owner-or-admin pattern
-- ============================================================================
alter table public.accounts     enable row level security;
alter table public.categories   enable row level security;
alter table public.transactions enable row level security;
alter table public.budgets      enable row level security;
alter table public.goals        enable row level security;
alter table public.debts        enable row level security;

-- ── accounts ────────────────────────────────────────────────────────────────
drop policy if exists "accounts owner or admin read"   on public.accounts;
drop policy if exists "accounts owner insert"          on public.accounts;
drop policy if exists "accounts owner update"          on public.accounts;
drop policy if exists "accounts owner delete"          on public.accounts;

create policy "accounts owner or admin read"
  on public.accounts for select
  using (user_id = auth.uid() or public.is_admin());

create policy "accounts owner insert"
  on public.accounts for insert
  with check (user_id = auth.uid());

create policy "accounts owner update"
  on public.accounts for update
  using (user_id = auth.uid());

create policy "accounts owner delete"
  on public.accounts for delete
  using (user_id = auth.uid());

-- ── categories ──────────────────────────────────────────────────────────────
drop policy if exists "categories owner or admin read" on public.categories;
drop policy if exists "categories owner write"         on public.categories;

create policy "categories owner or admin read"
  on public.categories for select
  using (user_id = auth.uid() or public.is_admin());

create policy "categories owner write"
  on public.categories for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ── transactions ────────────────────────────────────────────────────────────
drop policy if exists "transactions owner or admin read" on public.transactions;
drop policy if exists "transactions owner write"         on public.transactions;

create policy "transactions owner or admin read"
  on public.transactions for select
  using (user_id = auth.uid() or public.is_admin());

create policy "transactions owner write"
  on public.transactions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ── budgets ─────────────────────────────────────────────────────────────────
drop policy if exists "budgets owner or admin read" on public.budgets;
drop policy if exists "budgets owner write"         on public.budgets;

create policy "budgets owner or admin read"
  on public.budgets for select
  using (user_id = auth.uid() or public.is_admin());

create policy "budgets owner write"
  on public.budgets for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ── goals ───────────────────────────────────────────────────────────────────
drop policy if exists "goals owner or admin read" on public.goals;
drop policy if exists "goals owner write"         on public.goals;

create policy "goals owner or admin read"
  on public.goals for select
  using (user_id = auth.uid() or public.is_admin());

create policy "goals owner write"
  on public.goals for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ── debts ───────────────────────────────────────────────────────────────────
drop policy if exists "debts owner or admin read" on public.debts;
drop policy if exists "debts owner write"         on public.debts;

create policy "debts owner or admin read"
  on public.debts for select
  using (user_id = auth.uid() or public.is_admin());

create policy "debts owner write"
  on public.debts for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================================================================
-- updated_at triggers
-- ============================================================================
drop trigger if exists accounts_updated_at     on public.accounts;
drop trigger if exists transactions_updated_at on public.transactions;
drop trigger if exists budgets_updated_at      on public.budgets;
drop trigger if exists goals_updated_at        on public.goals;
drop trigger if exists debts_updated_at        on public.debts;

create trigger accounts_updated_at
  before update on public.accounts
  for each row execute function public.tg_set_updated_at();

create trigger transactions_updated_at
  before update on public.transactions
  for each row execute function public.tg_set_updated_at();

create trigger budgets_updated_at
  before update on public.budgets
  for each row execute function public.tg_set_updated_at();

create trigger goals_updated_at
  before update on public.goals
  for each row execute function public.tg_set_updated_at();

create trigger debts_updated_at
  before update on public.debts
  for each row execute function public.tg_set_updated_at();