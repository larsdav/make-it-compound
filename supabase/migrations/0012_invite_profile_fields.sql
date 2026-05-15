-- Add pre-filled profile fields to invites so they flow through to profiles on redemption
alter table invites
  add column if not exists first_name     text,
  add column if not exists last_name      text,
  add column if not exists household_size integer check (household_size > 0);

-- Track which admin invited each client on the profile itself
alter table profiles
  add column if not exists invited_by uuid references profiles(id) on delete set null;
