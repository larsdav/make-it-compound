-- ============================================================================
-- 0032_notifications.sql — in-app notifications + email tracking + unsubscribe
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Three pieces, one migration:
--
--   notifications              In-app notifications surfaced via the header
--                              bell. Each row is owned by a user; tracked
--                              read / dismissed independently. Stream over
--                              realtime so the bell updates live.
--
--   email_events               Append-only mirror of Resend webhook events
--                              (delivered, opened, bounced, complained,
--                              clicked). The admin dashboard reads aggregate
--                              counts; we keep raw rows for debugging.
--
--   profiles.unsubscribe_token Stable per-user token for unsubscribe links.
--                              We only need this for non-transactional
--                              sends (none yet, but the infra is here so
--                              the first newsletter doesn't ship without it).
-- ============================================================================

-- ── notification_type enum ──────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_type where typname = 'notification_type') then
    create type notification_type as enum (
      'plaid_reauth_required',
      'plaid_sync_failed',
      'plaid_connected',
      'unusual_activity',
      'data_export_ready',
      'account_deletion_scheduled',
      'account_deletion_cancelled',
      'coach_connected',
      'coach_disconnected',
      'subscription_payment_failed',
      'subscription_trial_ending',
      'system'
    );
  end if;
end$$;

-- ── notifications ───────────────────────────────────────────────────────────
create table if not exists public.notifications (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  type         notification_type not null,
  title        text not null,
  body         text,
  action_url   text,                   -- where the bell-row links to, if anywhere
  metadata     jsonb,
  read_at      timestamptz,
  dismissed_at timestamptz,
  created_at   timestamptz not null default now()
);

-- Most queries are "this user's recent unread / undismissed" — index for it.
create index if not exists notifications_user_unread_idx
  on public.notifications(user_id, created_at desc)
  where dismissed_at is null;

create index if not exists notifications_user_created_idx
  on public.notifications(user_id, created_at desc);

-- Idempotent helper: insert a notification unless an unread+undismissed one
-- of the same type for this user already exists. Prevents "5 reauth alerts
-- in a row" from a retrying webhook.
create or replace function public.upsert_notification(
  p_user_id   uuid,
  p_type      notification_type,
  p_title     text,
  p_body      text default null,
  p_action_url text default null,
  p_metadata   jsonb default null
)
  returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  existing_id uuid;
  new_id      uuid;
begin
  select id into existing_id
    from public.notifications
   where user_id = p_user_id
     and type    = p_type
     and read_at is null
     and dismissed_at is null
   limit 1;
  if existing_id is not null then
    return existing_id;
  end if;

  insert into public.notifications (user_id, type, title, body, action_url, metadata)
       values (p_user_id, p_type, p_title, p_body, p_action_url, p_metadata)
    returning id into new_id;
  return new_id;
end;
$$;

alter table public.notifications enable row level security;

drop policy if exists "notifications owner read"   on public.notifications;
drop policy if exists "notifications owner update" on public.notifications;
drop policy if exists "notifications admin read"   on public.notifications;

-- Owner sees their own; can mark read/dismiss. Cannot insert via RLS — only
-- the service-role server paths create notifications.
create policy "notifications owner read"
  on public.notifications for select
  using (user_id = auth.uid());

create policy "notifications owner update"
  on public.notifications for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "notifications admin read"
  on public.notifications for select
  using (public.is_admin());

-- Realtime — the bell needs live unread-count updates without a refresh.
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; end $$;

-- ── email_events (Resend webhook mirror) ────────────────────────────────────
-- Resend signs every webhook with svix; we verify in the route handler and
-- write here. Lifecycle event types: email.sent, email.delivered, .opened,
-- .clicked, .bounced, .complained, .delivery_delayed.
create table if not exists public.email_events (
  id            uuid primary key default gen_random_uuid(),
  resend_id     text,                  -- the email's resend id
  event_type    text not null,         -- 'email.delivered', etc.
  recipient     text not null,
  subject       text,
  payload       jsonb,                 -- full webhook body for forensics
  occurred_at   timestamptz not null,  -- the event time per Resend
  received_at   timestamptz not null default now(),
  constraint email_events_unique unique (resend_id, event_type, occurred_at)
);

create index if not exists email_events_recent_idx
  on public.email_events(received_at desc);

create index if not exists email_events_recipient_idx
  on public.email_events(recipient, received_at desc);

create index if not exists email_events_bounces_idx
  on public.email_events(received_at desc)
  where event_type in ('email.bounced', 'email.complained');

alter table public.email_events enable row level security;

drop policy if exists "email_events admin read" on public.email_events;
create policy "email_events admin read"
  on public.email_events for select
  using (public.is_admin());
-- No write policy — service role only.

-- ── profiles.unsubscribe_token ──────────────────────────────────────────────
alter table public.profiles
  add column if not exists unsubscribe_token text unique;

-- Backfill any rows that don't have one. encode(gen_random_bytes(24), 'hex')
-- gives a 48-char hex string — high-entropy and URL-safe.
update public.profiles
   set unsubscribe_token = encode(gen_random_bytes(24), 'hex')
 where unsubscribe_token is null;

-- Going forward, generate a token at row creation. We layer this on the
-- existing public.handle_new_user trigger via a small helper rather than
-- editing the trigger (which is the supabase-managed auth handler).
create or replace function public.tg_ensure_unsubscribe_token()
  returns trigger
  language plpgsql
as $$
begin
  if new.unsubscribe_token is null then
    new.unsubscribe_token := encode(gen_random_bytes(24), 'hex');
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_ensure_unsubscribe_token on public.profiles;
create trigger profiles_ensure_unsubscribe_token
  before insert on public.profiles
  for each row execute function public.tg_ensure_unsubscribe_token();

-- ── profiles.notification_prefs (opt-out flags) ─────────────────────────────
-- Single JSONB column so we can add new flags without an ALTER per channel.
-- The known shape: { "newsletter": bool, "product_updates": bool }. Defaults
-- are "subscribed" — opt-out, not opt-in. Transactional emails ignore this
-- entirely; the column is read only by the (future) newsletter path.
alter table public.profiles
  add column if not exists notification_prefs jsonb not null default '{}'::jsonb;
