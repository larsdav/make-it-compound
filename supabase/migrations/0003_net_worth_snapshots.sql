-- Net worth snapshots — one row per user per month
create table if not exists net_worth_snapshots (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  month           date not null,               -- first day of month, e.g. 2025-05-01
  net_worth_cents bigint not null default 0,
  assets_cents    bigint not null default 0,
  debts_cents     bigint not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (user_id, month)
);

create trigger tg_net_worth_snapshots_updated_at
  before update on net_worth_snapshots
  for each row execute procedure tg_set_updated_at();

-- RLS
alter table net_worth_snapshots enable row level security;

create policy "owner or admin can read net_worth_snapshots"
  on net_worth_snapshots for select
  using (user_id = auth.uid() or public.is_admin());

create policy "owner can insert net_worth_snapshots"
  on net_worth_snapshots for insert
  with check (user_id = auth.uid());

create policy "owner can update net_worth_snapshots"
  on net_worth_snapshots for update
  using (user_id = auth.uid());
