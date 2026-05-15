-- ============================================================================
-- 0007_audit_log.sql — append-only admin action log
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- The application writes here from:
--   • app/(app)/actions.ts                  (admin_send_summary_email)
--   • app/(admin)/admin/clients/[id]/page.tsx (admin_view_client)
--   • app/api/admin/invite/route.ts         (invite_created)
-- and reads from:
--   • app/(admin)/admin/audit/page.tsx
--
-- Security model:
--   • Admins SELECT all rows (via public.is_admin()).
--   • Any authenticated user can INSERT (so server-side actions running under
--     the caller's session can log their own admin actions).
--   • UPDATE and DELETE are blocked entirely (no policies) — append-only.
-- ============================================================================

create table if not exists public.audit_log (
  id              uuid primary key default gen_random_uuid(),
  actor_id        uuid references public.profiles(id) on delete set null,
  action          text not null,
  target_user_id  uuid references public.profiles(id) on delete set null,
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create index if not exists audit_log_created_idx     on public.audit_log(created_at desc);
create index if not exists audit_log_actor_idx       on public.audit_log(actor_id);
create index if not exists audit_log_target_idx      on public.audit_log(target_user_id);
create index if not exists audit_log_action_idx      on public.audit_log(action);

alter table public.audit_log enable row level security;

-- Drop any pre-existing policies so the migration can re-run cleanly.
drop policy if exists "admins can read audit log"   on public.audit_log;
drop policy if exists "authenticated can insert"     on public.audit_log;

create policy "admins can read audit log"
  on public.audit_log
  for select
  using (public.is_admin());

create policy "authenticated can insert"
  on public.audit_log
  for insert
  with check (auth.uid() is not null);

-- No UPDATE or DELETE policies — table is append-only by design.
-- (Postgres denies any action without a matching policy when RLS is enabled.)
