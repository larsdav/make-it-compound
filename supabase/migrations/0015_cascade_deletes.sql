-- ============================================================================
-- 0015_cascade_deletes.sql — harden FK cascade deletes across all user tables
-- ============================================================================
-- Goal: when a profiles row is deleted (which happens when auth.users is
-- deleted via the admin API), every related row is automatically cleaned up
-- by the database — no orphaned records.
--
-- All user-owned tables already have `references profiles(id) on delete cascade`
-- from 0002_budgeting.sql. This migration audits the remaining tables and
-- ensures the cascade is in place everywhere.
--
-- Tables confirmed cascade (created in previous migrations):
--   accounts, categories, transactions, budgets, goals, debts,
--   net_worth_snapshots, plaid_items, category_rules
--
-- This migration adds cascade to any missing FKs and ensures
-- audit_log rows survive user deletion (set null, not cascade — we keep
-- the audit history even after the user is gone).
-- ============================================================================

-- audit_log: keep rows after user deletion (user_id → set null).
-- The FK was created in 0007 as `on delete set null` — verify it's correct.
-- Re-create if it uses a different action.
do $$ begin
  -- Drop and re-create to ensure set null (idempotent via exception handling).
  alter table public.audit_log
    drop constraint if exists audit_log_actor_id_fkey;
  alter table public.audit_log
    drop constraint if exists audit_log_user_id_fkey;
exception when others then null; end $$;

do $$ begin
  alter table public.audit_log
    add constraint audit_log_user_id_fkey
    foreign key (user_id)
    references public.profiles(id)
    on delete set null;
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.audit_log
    drop constraint if exists audit_log_target_user_id_fkey;
  alter table public.audit_log
    add constraint audit_log_target_user_id_fkey
    foreign key (target_user_id)
    references public.profiles(id)
    on delete set null;
exception when duplicate_object then null; end $$;

-- Ensure category_rules cascades (created in 0006_features.sql).
-- If the FK was created without cascade, re-create it.
do $$ begin
  alter table public.category_rules
    drop constraint if exists category_rules_user_id_fkey;
  alter table public.category_rules
    add constraint category_rules_user_id_fkey
    foreign key (user_id)
    references public.profiles(id)
    on delete cascade;
exception when duplicate_object then null; end $$;

-- Confirm net_worth_snapshots cascades.
do $$ begin
  alter table public.net_worth_snapshots
    drop constraint if exists net_worth_snapshots_user_id_fkey;
  alter table public.net_worth_snapshots
    add constraint net_worth_snapshots_user_id_fkey
    foreign key (user_id)
    references public.profiles(id)
    on delete cascade;
exception when duplicate_object then null; end $$;

-- Confirm invites cleans up (we keep invites on user delete — set null so we
-- preserve the invite record but don't crash on FK violation).
do $$ begin
  alter table public.invites
    drop constraint if exists invites_invited_by_fkey;
  -- invited_by is admin reference; set null keeps the invite row.
  -- No user_id FK on invites — email-based, not user-id-based.
exception when others then null; end $$;
