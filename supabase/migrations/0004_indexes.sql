-- Performance indexes for common query patterns

-- Transactions: most pages filter/sort by user + date
create index if not exists idx_transactions_user_date
  on transactions (user_id, date desc);

-- Transactions: budget page joins on category
create index if not exists idx_transactions_user_category
  on transactions (user_id, category_id);

-- Budgets: budget page filters by user + month
create index if not exists idx_budgets_user_month
  on budgets (user_id, month);

-- Net worth snapshots: dashboard history chart
create index if not exists idx_net_worth_snapshots_user_month
  on net_worth_snapshots (user_id, month desc);

-- Goals and debts: goals page
create index if not exists idx_goals_user
  on goals (user_id);

create index if not exists idx_debts_user
  on debts (user_id);

-- Accounts: common lookup
create index if not exists idx_accounts_user
  on accounts (user_id);
