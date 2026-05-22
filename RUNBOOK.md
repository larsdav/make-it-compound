# Runbook

Step-by-step procedures for operational incidents and recurring ops tasks. Each section is a self-contained playbook — start at the heading that matches your situation.

If you're in the middle of a SEV-1 security incident, see [SECURITY.md §4](SECURITY.md#4-incident-response) first.

---

## Contents

1. [How to handle a Plaid outage](#1-plaid-outage)
2. [How to handle a Supabase outage](#2-supabase-outage)
3. [How to roll back a bad deployment](#3-roll-back-a-bad-deployment)
4. [How to manually trigger a transaction sync](#4-manually-trigger-a-transaction-sync)
5. [How to investigate a suspected security incident](#5-investigate-a-suspected-security-incident)
6. [How to handle a user data deletion request](#6-handle-a-user-data-deletion-request)
7. [Quick references](#7-quick-references)

---

## 1. Plaid outage

**Symptoms:**
- `/app/transactions` shows stale data; new transactions stop appearing.
- The Plaid sync indicator never disappears.
- Admin dashboard shows the `failed` count climbing in `transactions_sync_queue`.
- Plaid status page (https://status.plaid.com/) shows a red incident.

**What's already protected automatically:**
- Page renders never call Plaid, so the user-visible read path keeps working.
- `callPlaid` retries with exponential backoff. After 5 consecutive failures the circuit breaker pauses for 60 s before retrying.
- Jobs that exceed `MAX_JOB_ATTEMPTS` move to `dead_letter` so we stop hammering.

**What to do:**

```bash
# 1. Confirm it's Plaid, not us.
#    Look at https://status.plaid.com/, then check our worker logs:
#    Cloudflare Dashboard → Workers & Pages → make-it-compound → Logs
#
#    Look for `callPlaid` failures or `circuit_breaker_open` log lines.

# 2. Lower the worker cadence so we don't burn rate limit when Plaid recovers.
#    Cloudflare Dashboard → Workers & Pages → make-it-compound → Cron Triggers
#    Temporarily change /api/jobs/process from `* * * * *` to `*/15 * * * *`.

# 3. Surface the state to users — they may otherwise file support tickets.
#    Run a one-off broadcast via the admin client:
```

```sql
-- In the Supabase SQL Editor, send an in-app notification to every active user.
-- Adjust the WHERE clause to scope by who you want to notify.
INSERT INTO public.notifications (user_id, type, title, body)
SELECT id, 'system', 'Bank sync delayed',
       'Plaid is experiencing an outage. New transactions are paused; existing data is unaffected. Updates will resume automatically.'
  FROM public.profiles
 WHERE id IN (SELECT user_id FROM public.subscriptions WHERE status IN ('active','trialing'));
```

```bash
# 4. Once Plaid recovers (status page green):
#    - Restore the cron cadence to */1 * * * *.
#    - Run a one-shot reconciliation to catch missed webhooks:
curl -X POST https://makeitcompound.com/api/jobs/reconcile \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"

# 5. Manually drain any dead-lettered jobs that look retryable:
```

```sql
-- Move dead-letter jobs back to pending so the worker retries them.
-- Only run after Plaid is confirmed healthy.
UPDATE public.transactions_sync_queue
   SET status = 'pending', attempts = 0, last_error = NULL
 WHERE status = 'dead_letter'
   AND created_at > now() - interval '6 hours';
```

```bash
# 6. After 30 minutes of clean operation, send the all-clear notification (same pattern as step 3).
```

**If the outage exceeds 12 hours**, individual users will start receiving `plaid_sync_failed` notifications (sent by the worker after the per-Item dead-letter threshold). That's working as intended — users need to know their data is stale.

---

## 2. Supabase outage

**Symptoms:**
- Every authenticated page render returns 500 or hangs.
- Realtime subscriptions disconnect; bell stops updating.
- Stripe webhooks accumulate retries (`webhook_events` rows stop appearing in our `received_at` timeline).

**What's already protected automatically:**
- Cloudflare-cached statics (`/`, `/blog/*`, `/pricing`, etc.) stay up — they're prerendered.
- Stripe retries its webhook for ~3 days, so a short outage doesn't lose billing events.
- Plaid retries webhooks for ~24 hours.

**What to do:**

```bash
# 1. Confirm via the Supabase status page: https://status.supabase.com/

# 2. Surface a maintenance banner. Edit components/layout/Header.tsx (or equivalent)
#    and push a no-DB-dependency banner. CF Pages can deploy with Supabase down.
#    Alternative: flip CF "I'm Under Attack" mode → static page only.

# 3. If only Auth is down (DB still up), users with valid session cookies
#    can still load pages. Magic-link sign-ins fail. Surface a banner
#    suggesting they wait.

# 4. If the DB is down entirely:
#    - Don't try to write workarounds. The data layer is durable.
#    - Monitor https://status.supabase.com/ and the project's metrics dashboard.
#    - Once Supabase recovers:
#      a. Trigger /api/jobs/reconcile to pick up any dropped Plaid webhooks.
#      b. Manually replay any Stripe events that may not have retried during the outage:
#         Stripe Dashboard → Developers → Events → filter to the outage window
#         → ⋮ → "Resend" on critical events (subscription.* and invoice.*).

# 5. Verify health after recovery:
curl -H "x-health-token: $HEALTH_CHECK_SECRET" https://makeitcompound.com/api/health
# Expect { status: "healthy", ... }.
```

**If the outage is regional and recoverable** — Supabase rarely loses data. Wait for recovery rather than attempting a manual restore.

**If Supabase loses data** — restore from the daily Supabase backup (Pro plan retains 7 days of point-in-time recovery). Coordinate with Supabase support via their dashboard.

---

## 3. Roll back a bad deployment

**Symptoms:**
- A new deploy breaks a critical surface (sign-in, billing, dashboard).
- Error rate climbs visibly in CF Pages metrics or browser console reports flood in.

### Cloudflare Pages — code rollback

```
1. Cloudflare Dashboard → Workers & Pages → make-it-compound → Deployments.
2. Find the LAST KNOWN GOOD deployment. The one before the bad one usually
   has a green check; the bad one has a red x or no users on it yet.
3. Click ⋮ next to the good deployment → "Rollback to this deployment".
4. Confirm. The rollback takes ~30 seconds.
5. Refresh the bad surface. Verify the issue is gone.
```

**Caveats:**
- Rollback ONLY reverts the worker code. Env vars stay current.
- If the bad deploy changed Stripe webhook handling AND a Stripe webhook fired during the window, the event is recorded in `webhook_events` with the OLD code's processing logic. You may need to re-run handlers manually after rollback.

### Database migration rollback

Migrations are designed to be additive — no down-migration files. If a migration broke the app:

```
1. Don't `DROP COLUMN` or `DROP TABLE` reactively. Other rows may have already
   been written that depend on the new structure.
2. Write a new migration `00XX_revert_NNNN_<name>.sql` that undoes ONLY the
   problematic part. Common patterns:
   - Drop a new constraint that's rejecting legitimate writes.
   - Add a default to a NOT-NULL column.
   - Drop an index that's causing query plan regressions.
3. Apply the revert migration to production: `supabase db push`.
```

### Coordinated rollback — code + schema

If a bad deploy depends on a bad migration:

```
1. Cloudflare Pages: roll back code first (UI works again).
2. Verify the UI doesn't depend on the bad migration's columns. If it does,
   you're in a partial-rollback state — write the schema revert URGENTLY.
3. Apply the schema revert: `supabase db push`.
4. Verify health: `/api/health` returns 200.
```

### Stripe / Plaid / Resend product config

These services hold state our code points at via env vars. If a deploy changed which Stripe price IDs we use:

```
1. CF Pages → Environment Variables → revert the offending var.
2. CF Pages → Deployments → ⋮ → "Retry deployment" on the current commit.
3. Stripe Dashboard → leave the old products active until you're sure no
   active subscriptions reference them.
```

---

## 4. Manually trigger a transaction sync

Three escalating tools, from "nudge" to "force-resync from scratch."

### A. Enqueue a sync job (preferred — uses the worker)

For one user / one Item:

```sql
-- Find the plaid_items row for the user.
SELECT id, item_id, user_id, status, cursor IS NOT NULL AS has_cursor
  FROM public.plaid_items
 WHERE user_id = '<user-uuid>'
   AND status != 'disconnected';

-- Enqueue. The worker will pick this up within ~1 min.
INSERT INTO public.transactions_sync_queue
  (plaid_item_id, user_id, trigger, status, scheduled_at)
VALUES ('<plaid-item-row-id>', '<user-uuid>', 'manual', 'pending', now());
```

Then trigger the worker immediately (don't wait for the cron):

```bash
curl -X POST https://makeitcompound.com/api/jobs/process \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

### B. Reset the cursor and resync the last 90 days

If the cursor has drifted (e.g., Plaid migration, manual DB edits, suspected corrupt sync):

```sql
-- WARNING: this re-pulls 90 days of transactions. Duplicates are de-duped
-- by plaid_transaction_id, so it's safe — but slow.
UPDATE public.plaid_items
   SET cursor = NULL,
       last_error = NULL,
       last_error_at = NULL
 WHERE id = '<plaid-item-row-id>';
```

Then enqueue a sync (per §A). The worker detects the null cursor and calls `/transactions/get` for 90 days instead of `/transactions/sync`.

### C. Reconcile all Items (catch dropped webhooks)

If many users seem stale at once:

```bash
curl -X POST https://makeitcompound.com/api/jobs/reconcile \
  -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
```

The reconciliation route finds Items not synced in N hours and enqueues sync jobs for each.

### Verify the sync worked

```sql
SELECT id, item_id, status, last_synced_at, cursor IS NOT NULL AS has_cursor
  FROM public.plaid_items
 WHERE id = '<plaid-item-row-id>';

-- And check the queue:
SELECT status, attempts, last_error
  FROM public.transactions_sync_queue
 WHERE plaid_item_id = '<plaid-item-row-id>'
 ORDER BY created_at DESC LIMIT 5;
```

---

## 5. Investigate a suspected security incident

Use this when an automated alert fires, when a user reports something suspicious, or when an audit-log anomaly stands out. For active SEV-1 response see [SECURITY.md §4](SECURITY.md#4-incident-response).

### Step 1 — preserve evidence

Before any other action, snapshot the relevant log slices. Postgres partitions get archived after 90 days and purged after 7 years; if the incident is older than 90 d, the data is in the `audit_log_archive` partitioned table.

```sql
-- Anchor: pick a time window around the suspicious event.
-- Replace timestamps as needed.

CREATE TEMP TABLE incident_audit AS
SELECT * FROM public.audit_log
 WHERE created_at BETWEEN '2026-05-18 00:00' AND '2026-05-18 23:59'
 ORDER BY created_at;

CREATE TEMP TABLE incident_coach_access AS
SELECT * FROM public.coach_access_log
 WHERE created_at BETWEEN '2026-05-18 00:00' AND '2026-05-18 23:59'
 ORDER BY created_at;

CREATE TEMP TABLE incident_webhooks AS
SELECT * FROM public.webhook_events
 WHERE received_at BETWEEN '2026-05-18 00:00' AND '2026-05-18 23:59'
 ORDER BY received_at;

-- Export each to CSV via the Supabase dashboard's table editor.
-- Save to a private secure location (1Password vault, encrypted local file).
```

### Step 2 — characterize the activity

```sql
-- Failed login attempts by IP, last 24h:
SELECT ip_address, COUNT(*) AS attempts,
       MIN(created_at) AS first_seen, MAX(created_at) AS last_seen
  FROM public.audit_log
 WHERE action = 'auth.login_failed'
   AND created_at > now() - interval '24 hours'
 GROUP BY ip_address
 ORDER BY attempts DESC
 LIMIT 20;

-- High-volume reads (one user reading many rows):
SELECT user_id, action, COUNT(*) AS reads
  FROM public.audit_log
 WHERE action LIKE '%.read'
   AND created_at > now() - interval '1 hour'
 GROUP BY user_id, action
HAVING COUNT(*) > 100
 ORDER BY reads DESC;

-- Admin actions by the admin user (verify these are intentional):
SELECT * FROM public.audit_log
 WHERE action LIKE 'admin.%' OR action LIKE 'ADMIN_%'
   AND created_at > now() - interval '7 days'
 ORDER BY created_at DESC;

-- Cross-user access attempts (someone trying to access a resource they don't own):
SELECT * FROM public.audit_log
 WHERE success = false
   AND action LIKE '%.read'
 ORDER BY created_at DESC
 LIMIT 50;
```

### Step 3 — characterize the affected user(s)

```sql
-- One user's full timeline:
SELECT created_at, action, resource_type, resource_id, success, ip_address, user_agent
  FROM public.audit_log
 WHERE user_id = '<uuid>'
   AND created_at > now() - interval '7 days'
 ORDER BY created_at;

-- Their auth events specifically:
SELECT created_at, action, ip_address, user_agent, metadata
  FROM public.audit_log
 WHERE user_id = '<uuid>'
   AND action LIKE 'auth.%'
 ORDER BY created_at DESC;
```

### Step 4 — contain

If the investigation confirms compromise:

```bash
# Revoke ALL sessions for the user (forces re-auth via magic link):
```

```sql
-- Via Supabase SQL Editor, but typically use the JS admin client.
-- Equivalent: supabase.auth.admin.signOut(uid, "global")
```

```bash
# Optionally lock the account by demoting role (no UI access):
```

```sql
UPDATE public.profiles SET role = 'customer' WHERE id = '<uuid>';
-- Document the demotion in audit_log.
INSERT INTO public.audit_log (user_id, action, resource_type, resource_id, success, metadata)
VALUES (NULL, 'admin.user.locked', 'profile', '<uuid>', true,
        jsonb_build_object('reason', 'suspected_compromise', 'incident_id', '<your-id>'));
```

### Step 5 — notify

Per [SECURITY.md §4](SECURITY.md#4-incident-response), notify affected users via `sendUnusualActivityEmail` if appropriate. Include the timeframe, the type of activity, and concrete next steps (change email password, enroll MFA, review the access log).

### Step 6 — fix the root cause

If the incident was made possible by a vulnerability in our code, patch it before clearing the account back to its prior state. Don't restore the user's role until the fix has shipped.

---

## 6. Handle a user data deletion request

GDPR Article 17 / CCPA Section 1798.105. The user has the right to be forgotten. The product has a built-in flow that handles 95% of cases.

### Self-service path (the default)

Users initiate deletion themselves:

1. User signs in → `/app/settings` → "Delete account" panel.
2. Confirms → `scheduleDeletion(userId, email)` runs:
   - Sets `profiles.deletion_scheduled_at` to now + 7 days.
   - Globally signs the user out via `auth.admin.signOut(uid, "global")`.
   - Sends `sendDeletionScheduledEmail` with a cancel CTA.
3. Within the 7-day grace window the user can cancel via the same UI.
4. Daily `/api/jobs/hard-delete` job runs:
   - Finds profiles where `deletion_scheduled_at < now()` and not yet hard-deleted.
   - Calls `hardDeleteUser(userId)`:
     - Revokes all Plaid Items via `revokeAllUserPlaidItems(userId, "account_deletion")`.
     - Cascade-deletes all owned data (RLS-protected cascade on FKs).
     - Deletes the `auth.users` row.
     - Sends `sendDeletionCompletedEmail`.

### Manual deletion (request received via email or support channel)

When a user emails asking for deletion but can't or won't use the in-app flow:

```bash
# 1. Verify the requester. Email-of-record only — never delete based on a
#    name alone. If the email contains the request, it's verified.
#    If it's a different channel, send a confirmation email to the address
#    on file and require a click-through to confirm.

# 2. Look up the user.
```

```sql
SELECT u.id, u.email, p.full_name, p.created_at, p.deletion_scheduled_at
  FROM auth.users u JOIN public.profiles p ON p.id = u.id
 WHERE u.email = '<requester-email>';
```

```bash
# 3. Schedule deletion. The user can still cancel within 7 days.
```

```sql
UPDATE public.profiles
   SET deletion_scheduled_at = now() + interval '7 days',
       deletion_requested_at = now()
 WHERE id = '<uuid>';

INSERT INTO public.audit_log (user_id, action, resource_type, resource_id, success, metadata)
VALUES ('<uuid>', 'account_deletion.initiated', 'profile', '<uuid>', true,
        jsonb_build_object('initiated_by', 'admin_manual_request', 'requester_email', '<email>'));
```

```bash
# 4. Email confirmation (use sendDeletionScheduledEmail). Cron will hard-delete
#    after 7 days.
```

### Immediate (no grace window) deletion

If a regulator or legal counsel directs immediate deletion (rare):

```bash
# Run hardDeleteUser directly via a one-off script. NO 7-day buffer.
# Use this ONLY when policy or law requires it.
```

```typescript
// scripts/hard-delete-now.ts (NOT committed)
import { hardDeleteUser } from "@/lib/lifecycle/deletion";

const userId = process.argv[2];
if (!userId) { console.error("Usage: hard-delete-now <uuid>"); process.exit(1); }

const result = await hardDeleteUser(userId);
console.log(result);
```

### Audit the deletion

```sql
-- After hard-delete, verify nothing remains.
SELECT 'profiles' AS t, COUNT(*) FROM public.profiles WHERE id = '<uuid>'
UNION ALL SELECT 'auth.users', COUNT(*) FROM auth.users WHERE id = '<uuid>'
UNION ALL SELECT 'accounts',  COUNT(*) FROM public.accounts WHERE user_id = '<uuid>'
UNION ALL SELECT 'transactions', COUNT(*) FROM public.transactions WHERE user_id = '<uuid>'
UNION ALL SELECT 'plaid_items', COUNT(*) FROM public.plaid_items WHERE user_id = '<uuid>'
UNION ALL SELECT 'subscriptions', COUNT(*) FROM public.subscriptions WHERE user_id = '<uuid>';
-- All counts must be 0.
```

`audit_log` entries are retained — they reference the deleted user_id but the user's PII is no longer joinable. Per spec, audit_log_archive is retained for 7 years.

### Data retained intentionally

- **`audit_log` rows** referencing the deleted user. Required for compliance + incident investigation. The `user_id` becomes a dangling reference; that's intentional.
- **Stripe records** of past subscriptions/invoices. Stripe is the system of record for billing; we delete OUR mirror but Stripe's records persist per their data retention policy. Coordinate with Stripe directly if the user requests deletion of their billing data with Stripe.
- **`webhook_events`** for any Stripe / Plaid events that touched this account. Retained until the standard purge (90 days for processed events).

Document each manual deletion in a private log so you can answer "did we delete this user?" later. The audit-log entry alone is the record of having done it.

---

## 7. Quick references

### Health check

```bash
curl -sH "x-health-token: $HEALTH_CHECK_SECRET" https://makeitcompound.com/api/health | jq
```

Expect `{ "status": "healthy", "timestamp": "..." }`. Anything else = problem.

### Job triggers

```bash
# Drain the transactions sync queue:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/process

# Process data exports:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/process-exports

# Reconcile (catch dropped webhooks):
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/reconcile

# Run the daily hard-delete sweep:
curl -X POST -H "Authorization: Bearer $JOBS_TRIGGER_SECRET" \
  https://makeitcompound.com/api/jobs/hard-delete
```

### Edge function triggers

```bash
# Run nightly retention manually:
curl -X POST -H "Authorization: Bearer $RETENTION_TRIGGER_SECRET" \
  https://<project>.supabase.co/functions/v1/nightly-retention

# Run daily cost monitor manually:
curl -X POST -H "Authorization: Bearer $COST_MONITOR_TRIGGER_SECRET" \
  https://<project>.supabase.co/functions/v1/daily-cost-monitor
```

### Common SQL snippets

```sql
-- Active subscribers count
SELECT plan, COUNT(*) FROM public.subscriptions WHERE status = 'active' GROUP BY plan;

-- Today's Plaid sync stats
SELECT status, COUNT(*) FROM public.transactions_sync_queue
 WHERE created_at > now()::date GROUP BY status;

-- Users with stale Plaid items (needs reauth more than 30 days)
SELECT * FROM public.find_stale_error_items('30 days');

-- Recent admin actions
SELECT * FROM public.audit_log
 WHERE action LIKE 'admin.%' OR action LIKE 'ADMIN_%'
 ORDER BY created_at DESC LIMIT 50;
```

### Cron schedules — at a glance

| What | Where | Cadence |
|---|---|---|
| `/api/jobs/process` (Plaid sync worker) | Cloudflare Cron Trigger | every minute |
| `/api/jobs/process-exports` | Cloudflare Cron Trigger | every 5 minutes |
| `/api/jobs/reconcile` | Cloudflare Cron Trigger | hourly |
| `/api/jobs/hard-delete` | Cloudflare Cron Trigger | daily |
| `maintain_monthly_partitions()` | `pg_cron` | daily 03:15 UTC |
| `nightly-retention` edge function | Supabase scheduled invocation | daily 03:30 UTC |
| `daily-cost-monitor` edge function | Supabase scheduled invocation | daily 13:00 UTC |



Phase 1 complete — all dev infrastructure provisioned
Save this somewhere — I'll need it for Phase 2:

D1 databases
Binding	Name	ID
DB_CORE	compound-core-dev	a4581e9e-0149-40ff-bab2-794771305d8a
DB_LEDGER	compound-ledger-dev	89dbeb91-1c0b-4d42-b53e-50e7552ed692
DB_AUDIT	compound-audit-dev	e70fa777-cf28-4c4f-bc5f-90cc3b0aef52
DB_SESSIONS	compound-sessions-dev	e146474d-b28d-477a-957a-dbcf1ad85d73
All schemas applied, all migrations 0001–0006 either applied or no-op (schema already includes them).

KV namespace
Binding	ID
KV_CACHE	c4b8e69dd642498ea9df7d02830e6422
R2 bucket
Binding	Bucket
R2	compound-files-dev
Queues
Binding	Queue	ID
PLAID_QUEUE	compound-plaid-queue-dev	0e5e1f1adeff4fbeb8f5cd4a8b2760bc
STRIPE_QUEUE	compound-stripe-queue-dev	4d26aa3d07a7493fb8eb81ca579899db
EMAIL_QUEUE	compound-email-queue-dev	175ec940b2bf4f2284cbc9d9e4c4691f
Vectorize
Binding	Index
VECTORIZE	compound-embeddings-dev


🔴 BLOCKERS — can't go live without these
Stripe in live mode
You're on sk_test_…. Switching to live requires:

Stripe account fully activated (business info, bank account, identity verification — can take a few days)
Create 5 LIVE prices in Stripe Dashboard (monthly, annual, coach starter/growth/pro). Same trial config (14 days on consumer prices).
Create a live webhook endpoint at https://makeitcompound.com/api/webhooks/stripe subscribed to the same 6 events. Note the new whsec_….
Rotate the 7 Stripe secrets on both workers: STRIPE_SECRET_KEY (sk_live_…), STRIPE_WEBHOOK_SECRET, 5 price IDs. Test mode keys keep working for dev.
Plaid in production mode
You're on sandbox. Switching requires:

Plaid production approval (you applied? If not, can take 1-2 weeks — Plaid reviews privacy policy, business description, intended use)
PLAID_ENV → production
PLAID_SECRET → production secret (sandbox + dev secrets stay for dev/test)
PLAID_WEBHOOK_SECRET → production webhook signing key
Supabase production email working
You verified the OTP code flow works in dev. For prod you need to:

Configure custom SMTP in prod Supabase project (Resend SMTP, same instructions as dev — bypasses the 4/hr free-tier limit)
Update the prod email template to show {{ .Token }} prominently
Verify a fresh sign-up actually delivers the code in < 5s
Sentry DSN set on production
Code is wired but the secret isn't set:

npx wrangler secret put NEXT_PUBLIC_SENTRY_DSN
npx wrangler secret put NEXT_PUBLIC_SENTRY_DSN --config wrangler.consumer.jsonc
Without this, error monitoring is a no-op.

[PLACEHOLDER] markers in marketing copy
CLAUDE.md flags these. Run:


grep -rn "\[PLACEHOLDER" app/ components/
Replace each one — hero screenshot, 3 testimonial quotes/names/results, pricing finalization. Three of these are visible-to-public copy you should NOT ship as-is.

og-image + favicon variants
CLAUDE.md pre-GA list:

public/og-image.png (1200×630) — what shows in Twitter/LinkedIn link previews
apple-icon.png (180×180)
icon.svg for modern browsers (you have .jpg versions already, but .svg is sharper)
Pricing constants ↔ Stripe live prices match
app/(main)/_home/pricing-constants.ts — make sure the dollar amounts displayed on /pricing actually match what the live Stripe prices charge. Easy to forget when flipping prices.

🟠 SHOULD-DO before launch
End-to-end smoke test with live keys
Once Stripe + Plaid are live, run through the real flow once with your own card + bank:

Sign up with a fresh email
Complete onboarding
Connect a real bank (your own, with $1 of real money to confirm)
Verify transactions sync
Upgrade to monthly ($12 charged to your card)
Cancel from billing settings (refund within 24h)
Delete account
If any step has a hidden bug, it'll surface here. Plan ~1 hour.

Apple/Google Mail rendering check
Send yourself the welcome + magic-link OTP + payment-succeeded emails. Open in:

Gmail web
Gmail iOS
Apple Mail
Outlook Make sure they don't look broken (common: dark-mode background contrast, button color inversion).
Cookie banner DECISION publicized
You decided no banner. Make sure /cookies page clearly states what cookies are used and why, since some EU traffic will hit it.

Sub-processor list page (for B2B sales)
/subprocessors — list Cloudflare, Supabase, Stripe, Plaid, Resend, Sanity. Required by SOC2-curious customers, helpful for transparency.

Stripe Tax (if charging US sales tax)
US sales tax on coach subscriptions (B2B SaaS) is complex. Either:

Enable Stripe Tax (auto-calculates, $0.50/transaction for tier 1) — recommended
Manually exempt B2B coach customers via reverse-charge
Just don't worry about it under $100k revenue thresholds in most states

🟡 NICE-TO-HAVE
Item	Why
Phase 2 of dev env (Phase 1 just done)	Will save you many hours of "did I just break prod?" once you have users. Critical for sustainable iteration, not for launch.

Lighthouse pass	Run Lighthouse against / and /app/dashboard. Target 90+ across all categories. Most likely culprits: largest contentful paint on the hero screenshot, layout shifts.
Sitemap.xml + robots.txt	You probably have these. Verify /app/* is noindex and the rest is allowed

Test the 60-second account deletion flow	Last audit caught a critical cross-DB bug here. Don't ship without re-testing this once after all our recent changes.

Live Sanity Studio access locked down	/studio returns 404 in production already. Confirm by trying to hit it.
Pen test	Required for SOC2 Type 2, recommended for any fintech. ~$5k via Cobalt/HackerOne. Schedule for 30 days after launch when you have real flows in production.

🔵 POST-LAUNCH (don't block on these)
Mobile app (Phase 2 dev env first, then React Native build)
SOC2 Type 1 audit
A/B testing pricing
Customer support tool (help docs, support@ email setup, maybe Intercom)

Household-aware reads — second pass. The initial household-sharing
ship updated the three highest-value read paths to use
getHouseholdReadScope + householdScopeSql (lib/household.ts):

  Done already:
    • /app                     (dashboard — full combined view)
    • /app/accounts            (combined accounts + plaid items)
    • /app/transactions        (combined feed + categories + recurring)

  Remaining surfaces that still filter strictly by user_id and would
  benefit from the same scope-expansion treatment:

    • /app/budget              — show combined budgets or owner's only?
                                  Open design question; default to
                                  combined for consistency
    • /app/goals               — combined goals (any member can see
                                  everyone's progress)
    • /app/debts               — combined debts (household net worth)
    • /app/analytics           — combined spend / income analytics
    • /app/forecast            — combined cash-flow projection
    • /app/interest            — combined interest paid summary
    • /app/taxes               — combined tax-line categorization
    • /app/subscriptions       — combined recurring subscriptions
    • /app/settings/categories — keep per-user (each user has their
                                  own categories; the combined view
                                  unions them via getCategoriesForScope
                                  which is already wired)
    • /app/settings/rules      — keep per-user (auto-categorization
                                  rules are personal)

  Pattern for each conversion:
    1. const scope = await getHouseholdReadScope(user.id, env);
    2. const sc = householdScopeSql(scope, "user_id");
    3. Replace WHERE user_id = ? with WHERE ${sc.whereClause}
    4. Replace .bind(userId, …) with .bind(...sc.binds, …)
    5. Cache helpers: prefer …ForScope variants where they exist.

  Mutations (every server action that creates/updates/deletes) MUST
  stay strictly per-user — the audit log blames the actual actor and
  a member can't accidentally edit the owner's records. The scope
  helpers are READ-ONLY by design.

  Lock-in: 16 tests in __tests__/lib/household.test.ts. The most
  important is "returns null when the user's profile.household_id is
  null" — guards against the original SSOT leak where owners with
  null household_id still saw their household via a separate JOIN.

WebAuthn / passkeys — defer. Supabase Auth doesn't ship native passkey support, so this is ~1-2 days of work building registration + verify ceremonies on top of `@simplewebauthn/server`. Strong UX win for users who want it but adds a parallel auth path that every "lost device" / coach-platform corner case needs re-thinking against. Revisit when there's concrete user demand or compliance pressure. See lib/mfa/ for the MFA work that already covers the SOC2-required factor.

UptimeRobot — depth monitoring beyond the single /api/health probe. The launch setup only wires the gated health endpoint. Enhance over time to catch failure modes a single probe can't see:

  1. Functional page monitors (5 needed, all free-tier):
     - Homepage `/` with keyword `Make It Compound` — catches blank renders, layout regressions
     - `/pricing` with keyword `$12` (current price string) — catches pricing-constant wipe / Stripe drift
     - `/login` with keyword `Welcome back` — proves auth pages render even if API issues elsewhere
     - `/blog` with keyword set to the title of a recent post — exercises Sanity integration
     - `https://consumer.makeitcompound.com` — separate worker, separate failure domain
  2. SSL certificate expiry monitor (UptimeRobot has built-in option, separate from HTTPS check). 30-day warning. Cloudflare auto-renews but a DNS misconfig can silently break renewal.
  3. Status page at `status.makeitcompound.com` (free on UptimeRobot). CNAME the subdomain; wire all monitors into one public board. Customers self-serve during incidents; you get a single pane of glass.
  4. Alerting thresholds:
     - Alert after 2 consecutive fails (not 1) — skips datacenter-side blips
     - Recovery alerts ON so you know when the incident ended
     - Maintenance windows around planned deploys so cron-deploy bounces don't page at 2am
  5. /api/health/deep — a new gated endpoint that exercises EVERY external dependency in one shot (D1, KV, R2, Stripe, Plaid, Resend). Monitor at 30-min interval (not 5-min — external API rate budgets). Catches problems the basic health probe can't see: revoked Stripe key, Plaid SDK breaking change, Resend domain unverified, R2 bucket access broken. ~80 lines of new code; ship after launch when you've absorbed the operational tempo. Gating identical to /api/health (HEAD + Bearer OR x-health-token).
  6. Alert routing:
     - Primary: SMS to your phone
     - Backup: email
     - Future: Slack / Discord webhook when you have an ops channel
     Each monitor attaches to all contacts at create time so a SEV-1 pages two channels.

Cost: SSL + 5 functional monitors + /api/health = 7 monitors, all free tier (50/account included). Status page free. Depth-monitoring endpoint adds zero recurring cost once built.
My honest recommended order for the next 2-3 weeks
Week 1 — billing path is live

Stripe live mode + new webhook + secrets (1-2 days waiting on Stripe approval)
End-to-end smoke test with live card
Week 2 — Plaid is live + emails work

Plaid production approval (apply now if you haven't — gating)
Custom SMTP in prod Supabase + template update
Resend domain checks all green
Email rendering QA across clients
Week 3 — launch readiness

All [PLACEHOLDER] content replaced
og-image + icons generated
Uptime monitoring hooked up
Final end-to-end smoke test
Soft launch to ~10 people first; full launch a week later if no surprises
Don't try to do mobile, Phase 2 dev, or SOC2 paperwork before launch. Real users → real signal about what to fix. Pre-launch perfectionism on those will delay launch without adding value.

Want me to start on any specific item from the blocker list? The fastest wins right now are setting Sentry + Session secrets (literally 2 commands) and replacing the [PLACEHOLDER] markers.