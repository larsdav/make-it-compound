-- Add last_active_at to profiles
alter table profiles
  add column if not exists last_active_at timestamptz;

-- Trigger function: stamp profiles.last_active_at whenever a user writes
-- to any of the main activity tables.
create or replace function public.tg_stamp_last_active()
  returns trigger language plpgsql security definer as $$
begin
  update profiles
     set last_active_at = now()
   where id = NEW.user_id
     and (last_active_at is null or last_active_at < now() - interval '1 hour');
  return NEW;
end;
$$;

-- Attach to each activity table (idempotent via drop-if-exists)
do $$ begin
  drop trigger if exists trg_last_active_transactions on transactions;
  create trigger trg_last_active_transactions
    after insert or update on transactions
    for each row execute function public.tg_stamp_last_active();

  drop trigger if exists trg_last_active_accounts on accounts;
  create trigger trg_last_active_accounts
    after insert or update on accounts
    for each row execute function public.tg_stamp_last_active();

  drop trigger if exists trg_last_active_budgets on budgets;
  create trigger trg_last_active_budgets
    after insert or update on budgets
    for each row execute function public.tg_stamp_last_active();

  drop trigger if exists trg_last_active_goals on goals;
  create trigger trg_last_active_goals
    after insert or update on goals
    for each row execute function public.tg_stamp_last_active();

  drop trigger if exists trg_last_active_debts on debts;
  create trigger trg_last_active_debts
    after insert or update on debts
    for each row execute function public.tg_stamp_last_active();
end $$;
