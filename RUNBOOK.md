# Runbook

Step-by-step procedures for operational incidents and recurring ops tasks. Each
section is a self-contained playbook — start at the heading that matches your
situation.

If you're in the middle of a SEV-1 security incident, see
[SECURITY.md §4](SECURITY.md#4-incident-response-process) first for the policy
(severity, evidence, notification); come back here for the executable steps.

> **Architecture reminder.** Application data lives in **six Cloudflare D1
> databases**, not Postgres. Supabase provides **auth/identity only**. Run
> queries with the Wrangler CLI:
>
> ```bash
> # Read (prod). Append `--env dev` and use the -dev DB name for dev.
> npx wrangler d1 execute <db-name> --remote --command "SELECT ..."
> # Apply a migration file:
> npx wrangler d1 execute <db-name> --remote --file=src/db/migrations/NNNN_x.sql
> ```
>
> | Binding | Database | Holds |
> |---|---|---|
> | `DB_CORE` | compound-core | profiles, accounts, plaid_items, subscriptions, coach_*, households, coach_access_log, transactions_sync_queue |
> | `DB_LEDGER` | compound-ledger | transactions, transaction_monthly_summary, account_holdings |
> | `DB_AUDIT` | compound-audit | audit_log, webhook_events, email_events, cost_alert_history |
> | `DB_SESSIONS` | compound-sessions | session_notes, coach_messages, coach_action_items, goal_proposals |
> | `DB_CACHE` | compound-cache | merchant_intelligence, fund_metrics |
> | `DB_NOTIFS` | compound-notifs | notifications |
>
> SQLite (D1) date math uses `datetime('now','-24 hours')`, **not** Postgres
> `now() - interval`.

---

## Contents

1. [Plaid outage](#1-plaid-outage)
2. [Supabase (auth) outage](#2-supabase-auth-outage)
3. [Roll back a bad deployment](#3-roll-back-a-bad-deployment)
4. [Manually trigger a transaction sync](#4-manually-trigger-a-transaction-sync)
5. [Investigate a suspected security incident](#5-investigate-a-suspected-security-incident)
6. [Handle a user data deletion request](#6-handle-a-user-data-deletion-request)
7. [Backups & restore (D1 Time Travel)](#7-backups--restore-d1-time-travel)
8. [Quick references](#8-quick-references)

---

## 1. Plaid outage

**Symptoms:**
- `/app/transactions` shows stale data; new transactions stop appearing.
- The admin dashboard shows the `failed` count climbing in `transactions_sync_queue`.
- Plaid status page (https://status.plaid.com/) shows a red incident.

**What's already protected automatically:**
- Page renders never call Plaid, so the user-visible read path keeps working.
- `callPlaid` retries with exponential backoff; after 5 consecutive failures the
  circuit breaker pauses 60 s before retrying.
- Sync runs only from the Cloudflare **Queue consumer** (webhook-driven) and the
  reconcile path — there's no tight polling loop to hammer Plaid.
- Jobs exceeding `MAX_JOB_ATTEMPTS` move to `dead_letter` so we stop retrying.

**What to do:**

```bash
# 1. Confirm it's Plaid, not us. Check https://status.plaid.com/ then our logs:
#    Cloudflare Dashboard → Workers & Pages → make-it-compound → Logs (and the
#    consumer worker). Look for `callPlaid` failures or `circuit_breaker_open`.

# 2. Surface the state to users (in-app notification — notifications live in
#    compound-notifs). Scope to active subscribers via their user_ids from core.
```

```bash
# Get active subscriber ids (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "SELECT user_id FROM subscriptions WHERE status IN ('active','trialing')"

# Insert a system notification per user (compound-notifs). Script this over the
# id list; one INSERT per user with a fresh uuid:
npx wrangler d1 execute compound-notifs --remote --command \
  "INSERT INTO notifications (id, user_id, type, title, body, created_at)
   VALUES ('<uuid>', '<user-id>', 'system', 'Bank sync delayed',
           'Plaid is experiencing an outage. New transactions are paused; existing data is unaffected. Updates resume automatically.',
           strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
```

```bash
# 3. Once Plaid recovers (status green), run a reconciliation to pick up any
#    webhooks dropped during the outage:
curl -X POST https://makeitcompound.com/api/jobs/reconcile \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"

# 4. Requeue dead-lettered jobs that look retryable (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "UPDATE transactions_sync_queue
      SET status='pending', attempts=0, last_error=NULL
    WHERE status='dead_letter'
      AND created_at > datetime('now','-6 hours')"

# 5. Drain the queue immediately rather than waiting for the cron:
curl -X POST https://makeitcompound.com/api/jobs/process \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

If the outage exceeds the per-Item dead-letter threshold, affected users get a
`plaid_sync_failed` notification — working as intended; they need to know their
data is stale.

---

## 2. Supabase (auth) outage

Supabase is now **auth/identity only** — application data is in D1 and is
unaffected by a Supabase outage. The impact is on sign-in and session refresh.

**Symptoms:**
- New magic-link sign-ins fail; session refresh fails.
- Users with a valid, unexpired session cookie can still load pages (middleware
  verifies the JWT locally via `verifyAccessTokenFast` — no Supabase round-trip
  on the happy path).

**What's already protected automatically:**
- Cloudflare-cached marketing pages stay up (prerendered, edge-cached).
- Local JWT verification means an in-flight session survives a short Auth blip
  until the token nears expiry (~1h).
- Paddle retries webhooks ~3 days; Plaid ~24h — billing/sync events aren't lost.

**What to do:**

```bash
# 1. Confirm via https://status.supabase.com/

# 2. Surface a maintenance banner if sign-in is broadly failing. Either ship a
#    no-DB banner (marketing pages deploy fine with Supabase down) or set the
#    maintenance KV flag to gate the app:
npx wrangler kv key put --binding=KV_CACHE "app:maintenance:active" "1" --remote
#    (Bypass for yourself with ?mic-bypass=$MAINTENANCE_BYPASS_TOKEN.)
#    Clear it on recovery:
npx wrangler kv key delete --binding=KV_CACHE "app:maintenance:active" --remote

# 3. On recovery:
curl -X POST https://makeitcompound.com/api/jobs/reconcile \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
#    Replay any Paddle webhook events from the outage window if needed:
#    Paddle Dashboard → Notifications → filter the outage window → Resend on
#    subscription.* events via /api/webhooks/paddle.

# 4. Verify health:
curl -sH "x-health-token: $HEALTH_CHECK_SECRET" https://makeitcompound.com/api/health
```

If Supabase loses **auth** data, restore from the Supabase project's
point-in-time recovery (coordinate via Supabase support). Application data in D1
is independent — see §7.

---

## 3. Roll back a bad deployment

**Symptoms:** a new deploy breaks a critical surface (sign-in, billing,
dashboard); error rate climbs in CF logs / Sentry.

### Worker code rollback (Cloudflare)

```
1. Cloudflare Dashboard → Workers & Pages → make-it-compound → Deployments.
2. Find the last known-good deployment (the one before the bad one).
3. ⋮ → "Rollback to this deployment" → confirm (~30 s).
4. Repeat for the consumer worker (make-it-compound-consumer) if the bad change
   touched queue/cron code.
5. Refresh the broken surface; verify it's fixed.
```

**Caveats:**
- Rollback reverts worker **code** only; env vars/secrets stay current.
- If the bad deploy changed Paddle/Plaid webhook handling AND an event fired
  during the window, that event is recorded in `webhook_events` (compound-audit);
  you may need to re-run/replay it after rollback.

### Database migration rollback

Migrations are **additive** — no down-migrations. If a migration broke the app:

```
1. Do NOT reactively DROP a column/table — rows depending on the new structure
   may already exist.
2. Write a new forward migration `00XX_revert_NNNN_<name>.sql` that undoes ONLY
   the problematic part (drop a bad constraint, add a default to a NOT NULL
   column, drop a regressing index).
3. Apply to EVERY environment (prod + dev), per the no-ad-hoc-DDL rule:
   npx wrangler d1 execute <db> --remote --file=src/db/migrations/00XX_revert_*.sql
   npx wrangler d1 execute <db>-dev --remote --file=src/db/migrations/00XX_revert_*.sql --env dev
4. Audit parity afterward:
   npx wrangler d1 execute <db> --remote --command \
     "SELECT sql FROM sqlite_master WHERE type='table' AND name='<table>'"
```

### Coordinated rollback — code + schema

If a bad deploy depends on a bad migration: roll back the worker code first (UI
works again), confirm the UI doesn't read the bad migration's columns, then
apply the schema revert.

### Third-party config (Paddle/Plaid/Resend)

These hold state our env vars point at. If a deploy changed which Paddle price
IDs we use: revert the offending secret on both workers
(`npx wrangler secret put <NAME>` / `--config wrangler.consumer.jsonc`) and
redeploy, leaving old `PADDLE_*_PRICE_ID` values active until no subscription
references them.

---

## 4. Manually trigger a transaction sync

Three escalating tools, "nudge" → "force resync."

### A. Enqueue a sync job (preferred)

```bash
# Find the user's Plaid items (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "SELECT id, item_id, status, (cursor IS NOT NULL) AS has_cursor
     FROM plaid_items WHERE user_id='<user-id>' AND status!='disconnected'"

# Enqueue a job (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "INSERT INTO transactions_sync_queue (id, plaid_item_id, user_id, trigger, status, scheduled_at)
   VALUES ('<uuid>', '<plaid-item-row-id>', '<user-id>', 'manual', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
```

```bash
# Drain it now (don't wait for cron):
curl -X POST https://makeitcompound.com/api/jobs/process \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

### B. Reset the cursor and resync (cursor drift / suspected corruption)

```bash
# Null the cursor — the next sync calls /transactions/get for 24 months
# instead of /transactions/sync. Duplicates are de-duped by
# plaid_transaction_id, so this is safe but slow.
npx wrangler d1 execute compound-core --remote --command \
  "UPDATE plaid_items SET cursor=NULL, last_error=NULL, last_error_at=NULL
    WHERE id='<plaid-item-row-id>'"
```
Then enqueue + drain per §A.

### C. Reconcile all Items (many users stale at once — catch dropped webhooks)

```bash
curl -X POST https://makeitcompound.com/api/jobs/reconcile \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

### Verify

```bash
npx wrangler d1 execute compound-core --remote --command \
  "SELECT status, attempts, last_error
     FROM transactions_sync_queue
    WHERE plaid_item_id='<plaid-item-row-id>'
    ORDER BY created_at DESC LIMIT 5"
```

---

## 4b. Remove an orphaned Plaid Item (no access token — Plaid Dashboard only)

An **orphaned Item** is one Plaid created (and is billing for) but we never
persisted — caused by a failed initial link where `/api/plaid/exchange` threw
after `itemPublicTokenExchange` but before the D1 INSERT. We hold no access
token, so `/item/remove` is not callable from our worker.

**Symptoms:** recurring `plaid.item_not_found` audit entries for a specific
`item_id`; the worker skips them (since 2026-05-30) but Plaid keeps billing.

**Fix (human only):**

1. Log in to the [Plaid Dashboard](https://dashboard.plaid.com) → **Items**.
2. Search for the item_id (e.g. `qkbdQvxEOPu...`).
3. Click the item → **Remove item**. This stops billing and stops Plaid from
   firing further webhooks.

**After removal:** the skip-path in `lib/queue/worker.ts` continues to handle
any stale queued jobs gracefully (marks them `skipped`). No code change needed.

**Known orphans to remove:**

| item_id (prefix) | user_id (prefix) | failed_at       | notes              |
|------------------|------------------|-----------------|---------------------|
| qkbdQvxEOPu...   | cbde02ba…        | 2026-05-22      | remove from Plaid   |

---

## 5. Investigate a suspected security incident

For policy (severity, notification timelines) see
[SECURITY.md §4](SECURITY.md#4-incident-response-process). This section is the
executable evidence-gathering.

### Step 1 — preserve evidence (before any containment)

`audit_log` and `webhook_events` older than 90 days are archived to R2 as NDJSON
(`archives/audit/<YYYY>/<MM>/...`) and deleted from D1. If the incident is within
90 days the rows are still in compound-audit; otherwise pull from R2.

```bash
# Audit window (compound-audit). Export to a private, encrypted location.
npx wrangler d1 execute compound-audit --remote --json --command \
  "SELECT * FROM audit_log
    WHERE created_at BETWEEN '2026-05-18T00:00:00Z' AND '2026-05-18T23:59:59Z'
    ORDER BY created_at" > incident_audit.json

# Coach data-access events (compound-core):
npx wrangler d1 execute compound-core --remote --json --command \
  "SELECT * FROM coach_access_log
    WHERE created_at BETWEEN '2026-05-18T00:00:00Z' AND '2026-05-18T23:59:59Z'
    ORDER BY created_at" > incident_coach_access.json

# Webhook events (compound-audit):
npx wrangler d1 execute compound-audit --remote --json --command \
  "SELECT * FROM webhook_events
    WHERE received_at BETWEEN '2026-05-18T00:00:00Z' AND '2026-05-18T23:59:59Z'
    ORDER BY received_at" > incident_webhooks.json
```

**Confirm the audit chain is intact** (tamper detection): the daily cron runs
`checkAuditChainIntegrity` and emails on any break, but verify on demand by
reading back `prev_hash`/`row_hash` and recomputing — or check the cached
result:

```bash
npx wrangler kv key get --binding=KV_CACHE "metrics:auditChainIntegrity" --remote
# { ok, brokenCount, scanned, checkedAt } — ok:false means a row was deleted or
# edited in place. Treat as SEV-1.
```

### Step 2 — characterize the activity (compound-audit)

```bash
# Failed logins by IP, last 24h:
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT ip_address, COUNT(*) AS attempts, MIN(created_at) first_seen, MAX(created_at) last_seen
     FROM audit_log
    WHERE action='auth.login_failed' AND created_at > datetime('now','-24 hours')
    GROUP BY ip_address ORDER BY attempts DESC LIMIT 20"

# High-volume reads (possible scraping / mass export):
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT user_id, action, COUNT(*) AS reads
     FROM audit_log
    WHERE action LIKE '%.read' AND created_at > datetime('now','-1 hours')
    GROUP BY user_id, action HAVING reads > 100 ORDER BY reads DESC"

# Admin actions (verify intentional):
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT * FROM audit_log
    WHERE (action LIKE 'admin.%' OR action LIKE 'ADMIN_%')
      AND created_at > datetime('now','-7 days')
    ORDER BY created_at DESC"

# Failed cross-user access attempts:
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT * FROM audit_log WHERE success=0 AND action LIKE '%.read'
    ORDER BY created_at DESC LIMIT 50"
```

### Step 3 — one user's timeline

```bash
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT created_at, action, resource_type, resource_id, success, ip_address, user_agent
     FROM audit_log WHERE user_id='<uuid>' AND created_at > datetime('now','-7 days')
    ORDER BY created_at"
```

### Step 4 — contain

```bash
# Revoke ALL sessions (forces re-auth). Use the Supabase admin client:
#   await supabase.auth.admin.signOut('<uuid>', 'global')
# (Equivalent to the sign-out workflow step used by account deletion.)

# Optionally lock the account by demoting role (no portal access) — compound-core:
npx wrangler d1 execute compound-core --remote --command \
  "UPDATE profiles SET role='customer' WHERE id='<uuid>'"
# Then bust the cached profile/gate so it takes effect immediately:
npx wrangler kv key delete --binding=KV_CACHE "profile:<uuid>" --remote
npx wrangler kv key delete --binding=KV_CACHE "gate:<uuid>" --remote
```

Record every action with timestamps in the incident timeline (SECURITY.md §4.7).

### Step 5 — notify & fix

Follow [SECURITY.md §5](SECURITY.md#5-breach-notification) for notification.
Patch the root cause through the normal CI gates before restoring the account's
prior state.

---

## 6. Handle a user data deletion request

GDPR Art. 17 / CCPA §1798.105. The product handles 95% of cases self-service.

### Self-service path (default)

1. User → `/app/settings` → "Delete account" → confirm (MFA step-up if enrolled).
2. `scheduleDeletion(userId, email)` sets `profiles.deletion_scheduled_at = now +
   7 days`, globally signs the user out, and emails a cancel CTA.
3. Within the 7-day grace window the user can cancel from the same UI.
4. The daily `/api/jobs/hard-delete` job finds due rows and runs the
   **AccountDeletionWorkflow** (consumer worker). Each step calls back into the
   main worker via `/api/internal/account-deletion/step` (bearer
   `JOBS_TRIGGER_SECRET`): `lookup → revoke-plaid → delete-embeddings →
   sign-out → delete-d1 → delete-auth → send-email`. This revokes Plaid Items,
   deletes Vectorize embeddings, deletes the user's rows across all D1 DBs,
   deletes the Supabase `auth.users` row, and emails confirmation.

### Manual deletion (request via email/support)

```bash
# 1. Verify the requester via the email-of-record. Never delete on a name alone.

# 2. Look up the user (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "SELECT id, full_name, created_at, deletion_scheduled_at FROM profiles
    WHERE id=(SELECT id FROM profiles WHERE ... )"
#    (Resolve email→id via the Supabase admin API; profiles is keyed by auth id.)

# 3. Schedule deletion with the 7-day grace window (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "UPDATE profiles
      SET deletion_scheduled_at=datetime('now','+7 days'),
          deletion_requested_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id='<uuid>'"
```
The daily hard-delete sweep handles the rest. Trigger it on demand:
```bash
curl -X POST https://makeitcompound.com/api/jobs/hard-delete \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

### Immediate (no grace) deletion — only if law/counsel requires

Run `hardDeleteUser(userId)` directly via a one-off, **uncommitted** script
(`scripts/hard-delete-now.ts`). No 7-day buffer.

### Verify the erase

```bash
for db in compound-core compound-ledger; do
  npx wrangler d1 execute $db --remote --command \
    "SELECT 'profiles' t, COUNT(*) n FROM profiles WHERE id='<uuid>'
     UNION ALL SELECT 'accounts', COUNT(*) FROM accounts WHERE user_id='<uuid>'
     UNION ALL SELECT 'transactions', COUNT(*) FROM transactions WHERE user_id='<uuid>'" 2>/dev/null
done
# Plus plaid_items, subscriptions (core) and notifications (compound-notifs).
# All counts must be 0. Confirm the Supabase auth.users row is gone too.
```

### Data retained intentionally

- **`audit_log` rows** referencing the deleted `user_id` — required for
  compliance + incident investigation. The id becomes a dangling reference by
  design (no PII is joinable once the profile is gone).
- **Paddle records** — Paddle is the Merchant of Record for billing; we delete our
  mirror but Paddle's records persist per their retention. Coordinate with
  Paddle if the user wants billing data deleted there too.
- **`webhook_events`** that touched the account — retained until the standard
  90-day purge.

Document each manual deletion privately so you can later answer "did we delete
this user?" The `account_deletion.completed` audit entry is the record.

---

## 7. Backups & restore (D1 Time Travel)

The primary datastore is Cloudflare D1. Each database supports **Time Travel** —
point-in-time restore for the last **30 days** via a bookmark or timestamp.

```bash
# Inspect the current restore window / get a bookmark for a point in time:
npx wrangler d1 time-travel info <db-name>
npx wrangler d1 time-travel info <db-name> --timestamp=2026-05-18T12:00:00Z

# Restore a database to a timestamp or bookmark (DESTRUCTIVE — overwrites current
# state with the historical snapshot). Confirm scope before running.
npx wrangler d1 time-travel restore <db-name> --timestamp=2026-05-18T12:00:00Z
# or:
npx wrangler d1 time-travel restore <db-name> --bookmark=<bookmark-id>
```

**Targets:** RPO ≤ 24h, RTO ≤ 4h. **Test a restore at least annually** (restore a
non-prod DB or a copy, verify row counts + a spot query) and record the date +
result as audit evidence.

**Cold archives (R2):** data past its hot window (`audit_log`/`webhook_events`
>90d, transactions >24 months, email events) is archived as gzipped NDJSON under
`archives/...` in the `compound-files` bucket. This is the durable record beyond
D1's 30-day Time Travel window. The export endpoint falls back to R2 for
transactions older than the hot window.

**Auth (Supabase):** point-in-time recovery per the Supabase plan.

---

## 8. Quick references

### Health check

```bash
curl -sH "x-health-token: $HEALTH_CHECK_SECRET" https://makeitcompound.com/api/health | jq
# Expect { "status": "healthy", "timestamp": "..." }. Anything else = problem.
```

### Job triggers (bearer `JOBS_TRIGGER_SECRET`)

```bash
# Drain the Plaid sync queue:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" https://makeitcompound.com/api/jobs/process
# Process data exports:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" https://makeitcompound.com/api/jobs/process-exports
# Reconcile (catch dropped webhooks):
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" https://makeitcompound.com/api/jobs/reconcile
# Daily hard-delete sweep:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" https://makeitcompound.com/api/jobs/hard-delete
```

### Cron schedules — at a glance

Cloudflare Cron Triggers drive the workers (no pg_cron, no Supabase edge
functions). The daily maintenance pass is `runDailyCron` on the **consumer
worker** at 02:00 UTC and includes: D1 size monitoring, audit/transaction/email
archival, notifications cleanup, cost-threshold alerts, **audit-chain integrity
check**, bill reminders, coach activation reminders, transfer-pairing retry, and
the enrich drain.

| What | Where | Cadence |
|---|---|---|
| Plaid sync queue consumer | Cloudflare Queue (auto-fires on webhook) | event-driven |
| `/api/jobs/process` (reconciliation drain) | Cloudflare Cron Trigger | every minute |
| `/api/jobs/process-exports` | Cloudflare Cron Trigger | every 5 minutes |
| `/api/jobs/reconcile` | Cloudflare Cron Trigger | every 15–30 min |
| `runDailyCron` (archival, alerts, audit integrity, hard-delete sweep, …) | consumer worker `scheduled` | daily 02:00 UTC |

### Common D1 snippets

```bash
# Active subscribers by plan (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "SELECT plan, COUNT(*) FROM subscriptions WHERE status='active' GROUP BY plan"

# Today's sync stats (compound-core):
npx wrangler d1 execute compound-core --remote --command \
  "SELECT status, COUNT(*) FROM transactions_sync_queue
    WHERE created_at > date('now') GROUP BY status"

# Recent admin actions (compound-audit):
npx wrangler d1 execute compound-audit --remote --command \
  "SELECT * FROM audit_log WHERE action LIKE 'admin.%' OR action LIKE 'ADMIN_%'
    ORDER BY created_at DESC LIMIT 50"
```

### Maintenance mode (KV)

```bash
npx wrangler kv key put    --binding=KV_CACHE "app:maintenance:active" "1" --remote   # on
npx wrangler kv key delete --binding=KV_CACHE "app:maintenance:active" --remote        # off
# Owner bypass while on: append ?mic-bypass=$MAINTENANCE_BYPASS_TOKEN to any URL.
```
