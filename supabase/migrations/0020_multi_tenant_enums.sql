-- ============================================================================
-- 0020_multi_tenant_enums.sql — enum changes for the SaaS pivot
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Adds new values to the existing user_role enum and creates three new enums
-- needed by 0021. ALTER TYPE ADD VALUE has worked inside a transaction since
-- Postgres 12 (Supabase is 15+), but the values cannot be USED in the same
-- transaction that added them — so this file is intentionally separated from
-- 0021_multi_tenant_tables.sql which references the new values.
--
-- Roles:
--   user      — legacy (created by the original coach-led product). Will be
--               backfilled to 'customer' in 0021.
--   customer  — self-serve SaaS account. New default for all signups.
--   coach     — verified financial coach. Read-only access to connected
--               customers via coach_connections.
--   admin     — platform admin. Locked at app layer to ADMIN_EMAIL.
-- ============================================================================

-- Add new role values (idempotent via IF NOT EXISTS).
--
-- We also defensively ensure 'user' and 'client' exist as enum members,
-- because the production database in different environments has been
-- observed to have one or the other (the TS code queried 'client'; the
-- original 0000 migration declared 'user'). The 0021 backfill UPDATE
-- references both literals — they must exist in the enum even if no row
-- currently uses them.
alter type public.user_role add value if not exists 'user';
alter type public.user_role add value if not exists 'client';
alter type public.user_role add value if not exists 'customer';
alter type public.user_role add value if not exists 'coach';

-- ── Subscription enums ──────────────────────────────────────────────────────
-- legacy_free covers the grandfathered cohort (users who existed before the
-- SaaS pivot landed). free_trial is the 14-day starting plan for new signups.
do $$ begin
  create type subscription_plan as enum (
    'legacy_free',
    'free_trial',
    'monthly',
    'annual'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type subscription_status as enum (
    'trialing',
    'active',
    'past_due',
    'cancelled',
    'paused'
  );
exception when duplicate_object then null; end $$;

-- ── Coach-connection lifecycle ──────────────────────────────────────────────
do $$ begin
  create type coach_connection_status as enum (
    'pending',
    'active',
    'removed'
  );
exception when duplicate_object then null; end $$;
