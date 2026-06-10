# Background Jobs: Setup & Operations

Make It Compound uses a database-backed job queue to process Plaid webhooks
and run reconciliation outside the user request path. This document covers
how to wire up the cron triggers that drive the system.

For implementation details (tables, library structure, retry semantics),
see [`lib/queue/`](../lib/queue/) and [migration 0017](../supabase/migrations/0017_background_processing.sql).

---

## 1. The two cron-triggered routes

| Route | Purpose | Suggested cadence |
|---|---|---|
| `POST /api/jobs/process` | Drains `transactions_sync_queue` — claims pending jobs, runs Plaid sync, retries or dead-letters on failure | every **1–2 minutes** |
| `POST /api/jobs/reconcile` | Re-enqueues stale Plaid items, resets stuck jobs, picks up orphaned webhook events | every **15–30 minutes** |

Both routes require `Authorization: Bearer ${JOBS_TRIGGER_SECRET}` and
return JSON counters (drained, succeeded, failed, dead-lettered) for
observability.

The `process` route also accepts `?max=N` (default `10`, capped at `50`)
to bound work per invocation against the Cloudflare CPU budget.

---

## 2. Generate the trigger secret

```bash
openssl rand -hex 32
```

Set the result as `JOBS_TRIGGER_SECRET` in **CF Pages → Settings → Environment
Variables** (Production environment, encrypted). The schema requires at least
32 characters; the openssl command produces 64 hex chars.

Without this env var, both `/api/jobs/*` routes refuse every request — there
is no anonymous fallback.

---

## 3. Cron setup — Cloudflare Workers (recommended)

Cloudflare Pages does not run cron itself. The standard pattern is a tiny
Worker with cron triggers that fetches the job routes.

### a. Create the cron Worker

In a separate directory (or inside this repo under `workers/cron/`):

```toml
# wrangler.toml
name = "mic-cron"
main = "src/index.ts"
compatibility_date = "2025-01-01"

[triggers]
crons = [
  "*/2 * * * *",    # /api/jobs/process — every 2 min
  "*/15 * * * *",   # /api/jobs/reconcile — every 15 min
]

[vars]
APP_URL = "https://makeitcompound.com"
```

```ts
// src/index.ts
export interface Env {
  APP_URL: string;
  JOBS_TRIGGER_SECRET: string;  // set via `wrangler secret put`
}

export default {
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    const path = event.cron === "*/15 * * * *"
      ? "/api/jobs/reconcile"
      : "/api/jobs/process";

    const res = await fetch(`${env.APP_URL}${path}`, {
      method:  "POST",
      headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
    });

    if (!res.ok) {
      console.error(`${path} failed: ${res.status} ${await res.text()}`);
    } else {
      console.log(`${path}`, await res.json());
    }
  },
};
```

### b. Configure the secret in the Worker

```bash
wrangler secret put JOBS_TRIGGER_SECRET
# paste the same value you set in CF Pages env vars
```

### c. Deploy

```bash
wrangler deploy
```

Cron triggers fire even when no traffic hits the Worker. Logs land in the
Cloudflare dashboard under **Workers → mic-cron → Logs**.

---

## 4. Cron setup — alternatives

### GitHub Actions (free, easy if you already use Actions)

```yaml
# .github/workflows/cron.yml
name: Background jobs

on:
  schedule:
    - cron: "*/2 * * * *"      # process
    - cron: "*/15 * * * *"     # reconcile
  workflow_dispatch:

jobs:
  process:
    if: github.event.schedule == '*/2 * * * *'
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl -sS -X POST \
            -H "Authorization: Bearer ${{ secrets.JOBS_TRIGGER_SECRET }}" \
            "https://makeitcompound.com/api/jobs/process"

  reconcile:
    if: github.event.schedule == '*/15 * * * *'
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl -sS -X POST \
            -H "Authorization: Bearer ${{ secrets.JOBS_TRIGGER_SECRET }}" \
            "https://makeitcompound.com/api/jobs/reconcile"
```

**Note:** GitHub cron has 5–15 minute drift under load; use Cloudflare for
tight cadence.

### External cron services (cron-job.org, EasyCron, etc.)

Configure two schedules pointing at the same URLs with the bearer header.
Pick a service that supports custom headers and HTTPS.

---

## 5. Env var checklist

| Variable | Required for | Notes |
|---|---|---|
| `JOBS_TRIGGER_SECRET` | Both routes | ≥ 32 chars; same value in CF Pages **and** in the cron caller |
| `ADMIN_ALERT_EMAIL` | Dead-letter notifications | Where the "webhook dead-lettered" email goes |
| `RESEND_API_KEY` | Dead-letter notifications | Already required for transactional email |
| `RESEND_FROM_EMAIL` | Dead-letter notifications | Optional — defaults to `noreply@makeitcompound.com` |
| `SUPABASE_SERVICE_ROLE_KEY` | All queue work | Already required; the worker writes to admin-only tables |

Resilience tuning (all optional — defaults documented in [`lib/env.ts`](../lib/env.ts)):
`PLAID_RETRY_MAX`, `PLAID_REQUEST_TIMEOUT_MS`, `PLAID_CIRCUIT_BREAKER_THRESHOLD`, etc.

---

## 6. Verifying the setup

### Smoke test — manually trigger the worker

```bash
curl -X POST \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/process
```

Expected response (queue empty):
```json
{ "ok": true, "drained": 0, "succeeded": 0, "failed": 0,
  "deadLettered": 0, "emptyClaims": 1, "durationMs": 42 }
```

### Smoke test — reconciliation

```bash
curl -X POST \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/reconcile
```

Expected response (nothing stale):
```json
{ "ok": true, "staleItemsEnqueued": 0, "stuckJobsReset": 0,
  "stuckEventsReenqueued": 0, "durationMs": 38 }
```

### Inspect queue state from the Supabase dashboard

```sql
-- Pending and in-flight work
select status, count(*)
from transactions_sync_queue
group by status;

-- Recent webhook events
select webhook_type, webhook_code, status, attempts, received_at
from webhook_events
order by received_at desc
limit 20;

-- Dead-letter — anything here is a manual-intervention case
select id, source, last_error, attempts, failed_at, admin_notified
from failed_webhooks
order by failed_at desc;
```

---

## 7. Operating the system

### A webhook was dead-lettered — what now?

1. You receive an email at `ADMIN_ALERT_EMAIL` with the failed-webhook id and
   last error.
2. Inspect the row:
   ```sql
   select * from failed_webhooks where id = '<id>';
   ```
3. The full `raw_payload` is preserved — you can replay it manually after
   fixing the underlying bug:
   ```sql
   -- Once the root cause is fixed, reset the source event to receive again:
   update webhook_events
      set status = 'received', attempts = 0, last_error = null
    where id = (select webhook_event_id from failed_webhooks where id = '<id>');
   ```
   The next reconciliation pass will pick it up.

### A Cloudflare Queues message hit the DLQ — what now?

Separate layer from the D1 `webhook_events` flow above: all five Cloudflare
Queues consumers (`plaid`, `stripe`, `email`, `fanout`, `sync-trigger`) set
`dead_letter_queue: "compound-dlq"` (`compound-dlq-dev` in dev), so a message
that fails 3 deliveries lands there instead of being dropped. The DLQ
consumer (`handleDeadLetterBatch` in `src/workers/queue-consumer.ts`):

1. Logs `queue_message_dead_lettered` at error level → Sentry issue.
2. Emits a `queue.dead_letter` Analytics Engine metric (label1 = inferred
   source queue).
3. Writes a `queue_message_dead_lettered` row to `audit_log` (compound-audit)
   carrying the full payload.

To replay: pull the payload from the audit row and either re-send it
(`npx wrangler queues send <queue> --body '<json>'` after fixing the root
cause) or invoke the relevant lib helper directly. Email-queue drops also
show as `email.message_failed` metrics before they dead-letter.

### Jobs are piling up in `pending`

Check the worker route is being called: tail the cron Worker logs in the
Cloudflare dashboard. If the route is being called but returning
`emptyClaims: 1` despite pending rows, suspect the `claim_next_sync_job()`
function — its `SELECT FOR UPDATE SKIP LOCKED` only returns rows where
`scheduled_at <= now()`, so a clock skew or future `scheduled_at` from
back-off can mask work.

### Jobs are stuck in `processing`

The reconciliation pass auto-resets them after 15 minutes. To force it now:

```bash
curl -X POST \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/reconcile
```

### Circuit breaker is open

Check `/api/health` — the response includes `circuit_breakers.plaid.state`.
If `OPEN`, the worker is correctly backing off. After
`PLAID_CIRCUIT_BREAKER_RESET_MS` (default 60 s) it transitions to
`HALF_OPEN` and the next call probes Plaid. No manual action required.
