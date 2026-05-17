-- Performance indexes: text search and missing composite patterns

-- Enable pg_trgm for ILIKE-based text search on transactions.
-- Transactions page searches on name and merchant_name with .ilike('%q%').
-- Without trigram indexes these are full sequential scans.
create extension if not exists pg_trgm;

create index if not exists idx_transactions_name_trgm
  on transactions using gin (name gin_trgm_ops);

create index if not exists idx_transactions_merchant_name_trgm
  on transactions using gin (merchant_name gin_trgm_ops);

-- Recurring merchant detection: query filters by user_id + date range + amount_cents > 0
create index if not exists idx_transactions_user_date_positive
  on transactions (user_id, date)
  where amount_cents > 0;

-- Plaid items: webhook and sync queries filter by access_token or status
create index if not exists idx_plaid_items_user_status
  on plaid_items (user_id, status);

-- Category rules: rule application fetches all rules for a user
create index if not exists idx_category_rules_user
  on category_rules (user_id);

-- Transaction splits: split lookup always joins on transaction_id
create index if not exists idx_transaction_splits_txn
  on transaction_splits (transaction_id);

-- Audit log: admin audit viewer queries by user_id + created_at for time-range filtering
create index if not exists idx_audit_log_user_created
  on audit_log (user_id, created_at desc);
