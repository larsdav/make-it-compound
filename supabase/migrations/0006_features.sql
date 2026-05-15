-- Auto-categorization rules
create table if not exists category_rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users on delete cascade,
  pattern     text not null,
  match_type  text not null default 'contains' check (match_type in ('contains', 'startsWith', 'exact')),
  category_id uuid not null references categories on delete cascade,
  created_at  timestamptz not null default now()
);

alter table category_rules enable row level security;

create policy "owner or admin" on category_rules for all using (
  user_id = auth.uid() or exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'admin')
) with check (user_id = auth.uid());

create index if not exists idx_category_rules_user on category_rules(user_id);

-- Budget rollover flag (already has rollover column per schema, but ensure it exists)
alter table budgets add column if not exists rollover boolean not null default false;
alter table budgets add column if not exists rollover_cents integer not null default 0;

-- Transaction splits for split-transaction feature
create table if not exists transaction_splits (
  id             uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions on delete cascade,
  user_id        uuid not null references auth.users on delete cascade,
  category_id    uuid references categories on delete set null,
  amount_cents   integer not null,
  note           text,
  created_at     timestamptz not null default now()
);

alter table transaction_splits enable row level security;

create policy "owner or admin" on transaction_splits for all using (
  user_id = auth.uid() or exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'admin')
) with check (user_id = auth.uid());

create index if not exists idx_splits_transaction on transaction_splits(transaction_id);
create index if not exists idx_splits_user on transaction_splits(user_id);
