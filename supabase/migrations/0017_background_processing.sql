-- ============================================================================
-- 0017_background_processing.sql — webhook ingest queue, sync jobs, dead letter
-- ============================================================================
-- IDEMPOTENT: safe to re-run
-- ============================================================================
--
-- Three tables that together implement a database-backed background-job system:
--
--   webhook_events           Raw webhook payload storage with content-hash
--                            idempotency. One row per unique payload received
--                            from an upstream service. Lets us replay
--                            processing without re-receiving the webhook.
--
--   transactions_sync_queue  Work items for Plaid /transactions/sync calls.
--                            Created by webhook handlers, reconciliation jobs,
--                            and manual triggers; drained by a cron-triggered
--                            worker route. Uses status transitions
--                            (pending → processing → completed | failed).
--
--   failed_webhooks          Dead-letter store. A webhook event that exceeds
--                            the max-attempts threshold lands here, plus an
--                            admin notification flag.
--
-- Plus a SECURITY DEFINER function `claim_next_sync_job()` that performs the
-- atomic claim (SELECT FOR UPDATE SKIP LOCKED + state transition) needed for
-- safe concurrent workers.
--
-- All tables are RLS-enabled. Only admins can read; only the service-role
-- key can write. The app's anon-key sessions never touch these.
-- ============================================================================

-- ── Enums ───────────────────────────────────────────────────────────────────
do $$ begin
  create type webhook_event_status as enum (
    'received',       -- inserted, not yet processed
    'processing',     -- claimed by a worker
    'processed',      -- handled successfully
    'failed',         -- last attempt failed (still retryable)
    'dead_letter'     -- max attempts exceeded; moved to failed_webhooks
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type sync_job_status as enum (
    'pending',
    'processing',
    'completed',
    'failed',
    'dead_letter'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type sync_job_trigger as enum (
    'webhook',         -- enqueued by a Plaid webhook handler
    'reconciliation',  -- enqueued by the staleness checker
    'manual',          -- enqueued by an admin or user action
    'initial'          -- first sync after an account is linked
  );
exception when duplicate_object then null; end $$;

-- ── webhook_events ──────────────────────────────────────────────────────────
create table if not exists public.webhook_events (
  id                  uuid primary key default gen_random_uuid(),
  source              text not null,                       -- 'plaid', etc.
  -- Content hash from Plaid-Verification JWT's request_body_sha256.
  -- UNIQUE so a re-delivered webhook is a no-op insert.
  payload_hash        text not null unique,
  webhook_type        text,
  webhook_code        text,
  item_id             text,
  raw_payload         jsonb not null,
  signature_header    text,                                -- the Plaid-Verification JWT for replay
  status              webhook_event_status not null default 'received',
  attempts            integer not null default 0,
  last_attempt_at     timestamptz,
  last_error          text,
  received_at         timestamptz not null default now(),
  processed_at        timestamptz
);

create index if not exists webhook_events_status_received_idx
  on public.webhook_events(status, received_at);
create index if not exists webhook_events_item_idx
  on public.webhook_events(item_id);
create index if not exists webhook_events_received_idx
  on public.webhook_events(received_at desc);

alter table public.webhook_events enable row level security;

drop policy if exists "admins can read webhook events" on public.webhook_events;
create policy "admins can read webhook events"
  on public.webhook_events for select
  using (public.is_admin());

-- No INSERT/UPDATE/DELETE policies — service-role only.

-- ── transactions_sync_queue ─────────────────────────────────────────────────
create table if not exists public.transactions_sync_queue (
  id                  uuid primary key default gen_random_uuid(),
  plaid_item_id       text not null,                       -- references plaid_items.item_id (text FK below)
  user_id             uuid references public.profiles(id) on delete cascade,
  trigger             sync_job_trigger not null,
  webhook_event_id    uuid references public.webhook_events(id) on delete set null,
  status              sync_job_status not null default 'pending',
  scheduled_at        timestamptz not null default now(),
  started_at          timestamptz,
  completed_at        timestamptz,
  attempts            integer not null default 0,
  last_error          text,
  cursor_before       text,
  cursor_after        text,
  stats               jsonb,                               -- { added, modified, removed }
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists sync_queue_ready_idx
  on public.transactions_sync_queue(status, scheduled_at)
  where status = 'pending';
create index if not exists sync_queue_item_status_idx
  on public.transactions_sync_queue(plaid_item_id, status);
create index if not exists sync_queue_user_idx
  on public.transactions_sync_queue(user_id);

drop trigger if exists set_updated_at on public.transactions_sync_queue;
create trigger set_updated_at
  before update on public.transactions_sync_queue
  for each row execute function public.tg_set_updated_at();

alter table public.transactions_sync_queue enable row level security;

drop policy if exists "admins can read sync queue" on public.transactions_sync_queue;
create policy "admins can read sync queue"
  on public.transactions_sync_queue for select
  using (public.is_admin());

drop policy if exists "owner can read own jobs" on public.transactions_sync_queue;
create policy "owner can read own jobs"
  on public.transactions_sync_queue for select
  using (user_id = auth.uid());

-- ── failed_webhooks ─────────────────────────────────────────────────────────
create table if not exists public.failed_webhooks (
  id                  uuid primary key default gen_random_uuid(),
  webhook_event_id    uuid references public.webhook_events(id) on delete set null,
  source              text not null,
  payload_hash        text,
  raw_payload         jsonb not null,
  attempts            integer not null,
  last_error          text,
  failed_at           timestamptz not null default now(),
  admin_notified      boolean not null default false,
  admin_notified_at   timestamptz
);

create index if not exists failed_webhooks_unsent_idx
  on public.failed_webhooks(admin_notified, failed_at)
  where admin_notified = false;
create index if not exists failed_webhooks_failed_at_idx
  on public.failed_webhooks(failed_at desc);

alter table public.failed_webhooks enable row level security;

drop policy if exists "admins can read failed webhooks" on public.failed_webhooks;
create policy "admins can read failed webhooks"
  on public.failed_webhooks for select
  using (public.is_admin());

-- ── claim_next_sync_job() ───────────────────────────────────────────────────
-- Atomic claim using SELECT FOR UPDATE SKIP LOCKED so concurrent workers
-- don't fight for the same row. Transitions the job from 'pending' to
-- 'processing', increments attempts, stamps started_at, and returns the row.
-- Returns NULL if no job is ready.
create or replace function public.claim_next_sync_job()
  returns public.transactions_sync_queue
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  claimed public.transactions_sync_queue;
begin
  update public.transactions_sync_queue
     set status      = 'processing',
         started_at  = now(),
         attempts    = attempts + 1
   where id = (
     select id
       from public.transactions_sync_queue
      where status = 'pending'
        and scheduled_at <= now()
      order by scheduled_at asc
      limit 1
      for update skip locked
   )
   returning * into claimed;

  return claimed;
end;
$$;

-- ── notify_failed_webhook() ─────────────────────────────────────────────────
-- Helper to mark dead-letter rows as notified once an admin email has gone out.
create or replace function public.mark_failed_webhook_notified(p_id uuid)
  returns void
  language sql
  security definer
  set search_path = public
as $$
  update public.failed_webhooks
     set admin_notified    = true,
         admin_notified_at = now()
   where id = p_id;
$$;
