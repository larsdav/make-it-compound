-- ============================================================================
-- 0014_audit_log_v2.sql — extend audit_log with security fields
-- ============================================================================
-- Adds:
--   resource_type  — which entity was affected (account, transaction, etc.)
--   resource_id    — UUID of the specific record
--   ip_address     — client IP at time of action
--   user_agent     — browser/client UA string
--   success        — whether the action completed without error
--
-- RLS update:
--   Users can now read their OWN audit log rows (actor_id = auth.uid()).
--   Admins can read all rows (existing policy unchanged).
--   No row can be inserted without an authenticated session.
--   UPDATE and DELETE remain blocked (append-only).
-- ============================================================================

alter table public.audit_log
  add column if not exists resource_type  text,
  add column if not exists resource_id    uuid,
  add column if not exists ip_address     text,
  add column if not exists user_agent     text,
  add column if not exists success        boolean not null default true;

create index if not exists audit_log_resource_idx
  on public.audit_log(resource_type, resource_id);

-- Rename actor_id → user_id for clarity if it hasn't been renamed yet.
-- We check using pg_attribute to stay idempotent.
do $$ begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.audit_log'::regclass
      and attname   = 'actor_id'
      and attisdropped = false
  ) then
    alter table public.audit_log rename column actor_id to user_id;
  end if;
end $$;

-- Recreate indexes after potential rename (idempotent).
drop index if exists audit_log_actor_idx;
create index if not exists audit_log_user_idx on public.audit_log(user_id);

-- Update RLS: users can read their own rows.
drop policy if exists "users can read own audit log"  on public.audit_log;
drop policy if exists "admins can read audit log"     on public.audit_log;
drop policy if exists "authenticated can insert"      on public.audit_log;

create policy "users can read own audit log"
  on public.audit_log
  for select
  using (user_id = auth.uid());

create policy "admins can read audit log"
  on public.audit_log
  for select
  using (public.is_admin());

-- Service role bypasses RLS for inserts (used by the audit utility).
-- Regular authenticated users cannot insert directly from client.
-- The application uses the service-role-keyed admin client for audit writes
-- so we intentionally do NOT add a user-facing insert policy.
-- (Removing the old "authenticated can insert" policy closes a loophole where
--  a logged-in user could forge audit entries via the anon/user key.)
