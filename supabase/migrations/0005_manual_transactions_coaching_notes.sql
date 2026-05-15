-- Add is_manual flag to transactions (for manually-entered transactions)
alter table transactions
  add column if not exists is_manual boolean not null default false;

-- Add coaching_notes to profiles (admin-only field)
alter table profiles
  add column if not exists coaching_notes text;
