# Disaster Recovery Runbook

The 2am document. Every step is concrete; every command is exact. Routine ops
procedures (manual sync, security investigation, GDPR deletion, deploy rollback
detail) live in the root [RUNBOOK.md](../RUNBOOK.md) — this file is for when
infrastructure is **down or corrupted**.

Facts in this runbook were verified against `wrangler.jsonc`,
`wrangler.consumer.jsonc`, `src/workers/cron/daily.ts`, the webhook handlers,
and `lib/rate-limit.ts` on 2026-06-09. Note: there are **six** D1 databases,
not four — `compound-cache` and `compound-notifs` were split out of core (see
[db-split-plan.md](db-split-plan.md)).

Prerequisites for every procedure below:

- Wrangler CLI authenticated against account `64aa1ee0afc40580ee580b68139fd0ed`.
- `$JOBS_TRIGGER_SECRET` and `$HEALTH_CHECK_SECRET` from the secrets vault.
- Dashboard access: Cloudflare, Plaid (dashboard.plaid.com), Paddle
  (vendors.paddle.com), Supabase, Better Stack, Sentry.

---

## Section 1 — Infrastructure Map

### Components

| Component | What it is | What breaks if it's down |
|---|---|---|
| **`make-it-compound`** (main worker) | The Next.js app via OpenNext. Serves every page, Server Action, and `/api/*` route at `makeitcompound.com`. 15s CPU cap, smart placement. | Everything user-facing: marketing site, login, app, coach portal, webhooks ingestion. Total outage. |
| **`make-it-compound-consumer`** (consumer worker) | All async work at `consumer.makeitcompound.com`: 5 queue consumers, 5 cron triggers, the `NotificationHub` Durable Object (realtime bell/invalidation), and 2 Workflows (`AccountDeletionWorkflow`, `PlaidOnboardingWorkflow`). | Transaction sync stalls, emails stop, daily archive/cost-alert/integrity crons skip, realtime UI updates stop, account deletions and Plaid onboarding workflows pause. The web app itself stays up. |
| **D1 `compound-core`** | profiles, accounts, plaid_items, subscriptions (both surfaces), households, categories, coach_profiles, transactions_sync_queue, coach_access_log. | Auth gating fails once the 300s KV profile cache expires → logged-in app effectively down. Sync can't run. The single most critical database. |
| **D1 `compound-ledger`** | transactions, transaction_monthly_summary, account_holdings, recurring_streams. | Transactions/budget/dashboard/reports pages error; sync writes fail. Login and settings still work. |
| **D1 `compound-audit`** | Hash-chained audit_log, **webhook_events** (the Plaid + Paddle idempotency store), email_events, cost_alert_history. | Plaid/Paddle webhooks return 500 (they refuse to ACK what they can't record) → providers retry, nothing is lost, but no new events process until it's back. |
| **D1 `compound-sessions`** | session_notes, coach_messages, coach_action_items, goal_proposals, invites. | Coach platform + coach-thread surfaces error. Consumer app unaffected. |
| **D1 `compound-cache`** | merchant_intelligence (shared Plaid Enrich cache), fund_metrics. | Categorization quality degrades (falls back to AI/rules without enrich data); fund cards degrade. Nothing hard-fails for users. |
| **D1 `compound-notifs`** | In-app notifications (30-day retention). | Bell/notifications error; everything else fine. |
| **KV `KV_CACHE`** (`e6226dc1…`) | Profile/gate cache, categories cache, dashboard aggregates, coach directory, rate-limit counters (`rl:*`), maintenance flag. | Mostly graceful: profile/gate/category caches **fail open to D1** (slower, more D1 reads). Exception: `rateLimitKv` does **not** catch KV errors — see Scenario 10. |
| **Queues** (`compound-plaid/billing/email/fanout/sync-trigger-queue`) | Async hand-off, main → consumer. `max_retries: 3`, **no dead-letter queue configured** — after 3 failed deliveries a message is dropped. | Plaid sync survives drops (authoritative state is the D1 `transactions_sync_queue` row + the */30 reconcile cron). Email/fanout messages do NOT survive — a dropped email is a lost email. |
| **R2 `compound-files`** | User files, exports, and the **cold archives** (`archives/audit|webhooks|email-events|coach-access|transactions/...` as gzipped NDJSON). | Archiving cron fails (data stays in D1 — safe), exports/PDFs fail, avatar/logo serving fails. |
| **Supabase** (`vhtgxnhchlbucrkonogx`) | **Auth only** (magic link + TOTP). No app data. | New sign-ins fail. Existing sessions survive ~1h (middleware verifies JWTs locally via JWKS, no Supabase round-trip). |
| **Plaid** | Bank data, webhook-driven. | Sync stalls; read paths unaffected (pages never call Plaid inline). Circuit breaker + dead-letter in `transactions_sync_queue`. |
| **Paddle** | Billing (Merchant of Record), both surfaces. Paddle is the system of record. | Checkout/portal fail; existing access continues (gating reads our D1 mirror). Paddle retries webhooks for several days. |
| **Resend** | All email (main worker sends inline; consumer sends from the email queue). | Magic-link **login emails stop** → effectively an auth outage. Treat Resend down ≈ Supabase down. |

### Dependency order

```
Supabase auth ──► middleware (JWT verify is LOCAL; Supabase only needed for new sign-ins)
                   │
KV profile cache ──┤ (fails open to ↓)
                   ▼
compound-core ───► every authenticated request          ← single point of failure
                   │
Plaid webhook ───► compound-audit (webhook_events)      ← 500 here = provider retries (safe)
                   └► PLAID_QUEUE ► consumer worker ► compound-core (sync queue) + compound-ledger
Paddle webhook ──► compound-audit (dedup) ► compound-core (subscriptions mirror)
consumer crons ──► R2 archiving, cost alerts, audit integrity, reconcile backstop
magic-link auth ─► Resend (email delivery is on the login critical path)
```

Rule of thumb: **core down = app down. audit down = webhooks pause (recoverable).
Everything else degrades.**

---

## Section 2 — Failure Scenarios

### 2.1 D1 `compound-core` unavailable

- **Detection:** Better Stack health-probe alert (`/api/health` non-200);
  Sentry burst of D1 errors from `make-it-compound`; users report login loops.
  Confirm: `npx wrangler d1 execute compound-core --remote --command "SELECT 1"`
  and https://www.cloudflarestatus.com/ (look for "D1").
- **Immediate impact:** every authenticated surface fails as KV profile caches
  expire (≤300s). Marketing pages stay up (edge-cached). Webhooks that touch
  core (Paddle state writes, ITEM error handling) fail.
- **Recovery steps:**
  1. If it's a Cloudflare-side D1 incident: there is **no failover replica**.
     Enable maintenance mode so users see a banner instead of stack traces:
     ```bash
     npx wrangler kv key put --binding=KV_CACHE "app:maintenance:active" "1" --remote
     ```
     (Bypass for yourself: `?mic-bypass=$MAINTENANCE_BYPASS_TOKEN`.)
  2. Post to the status page (Section 4) and wait for Cloudflare. Nothing else
     is actionable.
  3. If the database is **corrupted** rather than down, restore via Time Travel
     (Section 3) — destructive, loses writes after the restore point.
  4. On recovery: clear maintenance mode, run
     `curl -X POST https://makeitcompound.com/api/jobs/reconcile -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"`,
     verify `curl -sH "x-health-token: $HEALTH_CHECK_SECRET" https://makeitcompound.com/api/health`.
- **Estimated recovery time:** CF-side outage: theirs to fix (historically
  minutes–hours). Time Travel restore: ~15–30 min.
- **Data loss window:** outage: none. Restore: everything written between the
  restore point and now (subscriptions state is re-derivable from Paddle;
  Plaid items are not — users whose links landed in the window must re-link).

### 2.2 D1 `compound-ledger` unavailable

- **Detection:** Sentry errors from transactions/budget/dashboard pages; sync
  jobs failing in `transactions_sync_queue`
  (`npx wrangler d1 execute compound-core --remote --command "SELECT status, COUNT(*) FROM transactions_sync_queue WHERE created_at > datetime('now','-1 hours') GROUP BY status"`).
- **Immediate impact:** money pages error; login/settings/coach messaging fine.
- **Recovery:** same as 2.1 (wait or Time Travel). Failed sync jobs retry
  automatically — the */30 reconcile cron re-claims stuck `processing` rows.
- **Data loss window (restore case):** transactions are re-fetchable from Plaid
  (reset cursors per RUNBOOK.md §4B after restore), but **user edits in the
  window — recategorizations, splits, notes, manual transactions — are gone**.

### 2.3 D1 `compound-audit` unavailable

- **Detection:** Plaid Dashboard → Developers → Webhooks shows delivery
  failures; Paddle Dashboard → Notifications shows the endpoint erroring.
- **Immediate impact:** both webhook handlers deliberately return 500 when they
  can't record the event (`recordWebhookEvent` failure path) — providers queue
  retries (Plaid ~24h, Paddle several days). `writeAuditLog` calls are
  fire-and-forget, so the rest of the app keeps working; audit rows for the
  window are silently missing (note this in the incident report — the chain
  has a gap, not a break).
- **Recovery:** wait or Time Travel. On recovery, providers' retries replay the
  backlog automatically; run reconcile as a belt-and-braces:
  ```bash
  curl -X POST https://makeitcompound.com/api/jobs/reconcile -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
  ```
- **Data loss window:** webhook events: none (provider retries). Audit-log
  entries during the outage: lost (accepted by design — never reconstruct or
  back-fill the hash chain).

### 2.4 D1 `compound-sessions` unavailable

- **Detection:** Sentry errors from `/coach/*` and `/app/coach-thread`.
- **Impact:** coach platform down; consumer budgeting unaffected.
- **Recovery:** wait or Time Travel.
- **Data loss window (restore case):** coach notes/messages written in the
  window are **permanently lost — there is no R2 archive for sessions tables**
  (only `coach_access_log`, which lives in core, is archived). This is the
  weakest backup posture of the six DBs.

(`compound-cache` and `compound-notifs`: same detection pattern; both are
degrade-only. Cache is rebuildable from Plaid Enrich over time; notifs has a
30-day retention anyway. Time Travel if corrupted, otherwise don't bother.)

### 2.5 Worker crashes in a loop

- **Detection:** Better Stack alert (main worker) or silence-of-the-crons
  (consumer). Tail live:
  ```bash
  npx wrangler tail make-it-compound --format pretty
  npx wrangler tail make-it-compound-consumer --format pretty
  ```
  Dashboard: Workers & Pages → *(worker)* → Logs / Observability. Sentry
  groups the crash. For the consumer also check Queues → each
  `compound-*-queue` → backlog depth climbing.
- **Which worker matters:**
  - **Main worker looping** = full outage. Roll back immediately.
  - **Consumer looping** = queues back up; each message retries 3× then is
    **dropped** (no DLQ). Plaid sync self-heals via the D1 job table +
    reconcile cron; **email and fanout messages dropped during the loop are
    lost**.
- **Stop it:**
  1. Roll back code: Dashboard → Workers & Pages → *(worker)* → Deployments →
     last-known-good → ⋮ → "Rollback to this deployment". CLI equivalent:
     `npx wrangler rollback` (add `--config wrangler.consumer.jsonc` for the
     consumer). Rollback reverts code only; secrets/vars stay current.
  2. If a **poison queue message** is crashing the consumer, pause that queue
     while you fix:
     ```bash
     npx wrangler queues pause-delivery compound-plaid-queue   # or whichever
     npx wrangler queues resume-delivery compound-plaid-queue  # after the fix
     ```
  3. After recovery, drain Plaid work immediately:
     `curl -X POST https://makeitcompound.com/api/jobs/process -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"`.
- **Recovery time:** rollback takes ~30s to propagate.
- **Data loss window:** main worker: requests during the loop (users retry).
  Consumer: emails/fanout messages that exhausted 3 retries during the loop.

### 2.6 Plaid webhooks stop being received

- **Detection:** no new rows:
  ```bash
  npx wrangler d1 execute compound-audit --remote --command \
    "SELECT COUNT(*) FROM webhook_events WHERE source='plaid' AND received_at > datetime('now','-6 hours')"
  ```
  Cross-check Plaid Dashboard → Developers → Webhooks for delivery failures,
  and https://status.plaid.com/. A wrong/rotated `PLAID_WEBHOOK_SECRET` or
  webhook-verification failures show as `signature_invalid` in the main
  worker's logs (`npx wrangler tail make-it-compound | grep -i plaid`).
- **Immediate impact:** transactions go stale. Existing data unaffected.
- **Built-in safety net:** the */30 reconcile cron
  (consumer worker → `POST /api/jobs/reconcile`) sweeps all items and enqueues
  syncs for anything stale — **dropped webhooks self-heal within ~30 minutes**.
- **Manual recovery:**
  1. Force a full reconcile now:
     `curl -X POST https://makeitcompound.com/api/jobs/reconcile -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"`
  2. Drain: `curl -X POST https://makeitcompound.com/api/jobs/process -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"`
  3. Single user stuck: RUNBOOK.md §4 (enqueue a `transactions_sync_queue` row
     by hand, then drain).
- **Double-processing is safe:** the handler dedupes on the payload SHA-256 in
  `webhook_events` (duplicate → 200 short-circuit), and the sync itself
  upserts by `plaid_transaction_id` — a replayed event or a re-run sync cannot
  double-insert transactions.
- **Recovery time / data loss:** ≤30 min automatic; zero loss (Plaid's cursor
  sync picks up everything missed).

### 2.7 Paddle webhooks stop being processed

- **Detection:** Paddle Dashboard (vendors.paddle.com) → Notifications →
  *(makeitcompound.com endpoint)* — error rate and pending retries are on that
  page. Our side:
  ```bash
  npx wrangler d1 execute compound-audit --remote --command \
    "SELECT COUNT(*) FROM webhook_events WHERE source='paddle' AND received_at > datetime('now','-24 hours')"
  ```
  Signature failures (after a secret rotation) appear as 400s in the endpoint's
  Paddle delivery log. After rotating the secret, re-put it and redeploy:
  `npx wrangler secret put PADDLE_WEBHOOK_SECRET`.
- **Immediate impact:** subscription state in D1 drifts from Paddle — new
  subscribers don't get access, cancellations keep access. Payments themselves
  are unaffected (Paddle processes regardless as the Merchant of Record).
- **Recovery:**
  1. Fix the cause (usually rollback per 2.5, or re-put the secret:
     `npx wrangler secret put PADDLE_WEBHOOK_SECRET`, then redeploy).
  2. Paddle auto-retries failed notifications for several days — most events
     replay themselves.
  3. For anything older or already marked failed: Paddle Dashboard →
     Notifications → Events → filter the outage window → open each
     `subscription.created` / `subscription.updated` / `subscription.canceled`
     / `transaction.completed` event → **Resend** to the endpoint.
  4. Replays are safe: the handler dedupes by Paddle `event_id` in
     `webhook_events`, and every handler upserts by
     `billing_customer_ref`/`billing_subscription_ref` — idempotent twice over.
- **Recovery time:** minutes after the fix (retries drain automatically).
- **Data loss window:** none if fixed within Paddle's retry window; beyond
  that, replay manually from the Paddle Dashboard Events log (Paddle retains
  events per their data-retention policy).

### 2.8 KV cache stale or unavailable

- **What degrades (gracefully):** profile/gate, categories, dashboard
  aggregates, wealth, coach directory, recurring caches — all wrapped in
  try/catch and **fail open to D1** (verified in `lib/subscription.ts`).
  Expect slower pages and higher D1 read volume, not errors.
- **What fails hard:** `rateLimitKv` (`lib/rate-limit.ts`) does **not** catch
  KV errors — a KV outage surfaces as 500s on the 11 routes that call it
  (sign-in, accept-invite, MFA recovery, coach connect/apply, refresh-balance,
  search, share-data, subscribe, funds search, recurring sync). Sign-in
  failing is the user-visible symptom.
- **Stale (wrong) cache after a bad write path:** flush the specific keys —
  ```bash
  npx wrangler kv key delete --binding=KV_CACHE "profile:<userId>" --remote
  npx wrangler kv key delete --binding=KV_CACHE "gate:<userId>" --remote
  npx wrangler kv key delete --binding=KV_CACHE "categories:<userId>:v3" --remote
  ```
  There is no "flush all" in KV; for a mass flush list-and-delete by prefix:
  ```bash
  npx wrangler kv key list --binding=KV_CACHE --prefix "profile:" --remote
  ```
  Worst case all caches stale: profile/gate TTLs out in ≤300s on its own.
- **Recovery time:** KV outages are CF-side (status page); cache-flush is
  immediate. **Data loss:** none — KV holds only derived data.

### 2.9 R2 archiving fails

- **Detection:** the 02:00 UTC `runDailyCron` wraps each archive batch in
  try/catch and logs `archive_audit_batch_failed` (and siblings) — search the
  consumer worker's logs: Workers & Pages → make-it-compound-consumer →
  Observability → Logs, query `archive_` + `failed`. Secondary signal: the
  daily D1-size monitoring shows `compound-audit`/`compound-ledger` growing
  past trend.
- **Immediate impact:** **none for users and no data at risk** — the archiver
  deletes from D1 only after the R2 put succeeds, so a failure leaves rows in
  D1 (hot, queryable). The risk is slow-burn: D1 size growth toward the 10 GB
  limit.
- **Manual trigger:** there is no standalone archive endpoint — archiving runs
  only inside `runDailyCron`. To re-run it now, hit the consumer worker's
  cron handler from the dashboard: Workers & Pages →
  make-it-compound-consumer → Settings → Trigger Events → "0 2 * * *" → Run
  (or just wait for the next 02:00 UTC pass — the cron is idempotent: R2 keys
  are deterministic, overwrites are fine, partial runs resume).
- **What's archived (and therefore at risk if BOTH D1 and R2 had issues):**
  audit_log/webhook_events/email_events/coach_access_log older than 90 days,
  transactions older than 24 months
  (`archives/<kind>/<YYYY>/<MM>/*.ndjson.gz`, transactions per
  `archives/transactions/<userId>/<month>`).
- **Recovery time:** next cron pass. **Data loss window:** none while D1 holds
  the rows.

### 2.10 Supabase auth outage

- **Detection:** https://status.supabase.com/; spike in magic-link failures;
  Better Stack login functional monitor.
- **Immediate impact:** new sign-ins and session refresh fail. Users with live
  sessions keep working (~1h — JWT verification is local via JWKS). App data
  (D1) is fully unaffected.
- **Fallback:** there is **no alternate identity provider** — this is a
  documented single dependency. Do not attempt to mint sessions manually.
- **Recovery steps:** RUNBOOK.md §2 has the full play: confirm status, set the
  maintenance flag if sign-in is broadly failing
  (`npx wrangler kv key put --binding=KV_CACHE "app:maintenance:active" "1" --remote`),
  post to the status page, clear + reconcile + health-check on recovery.
- **Communication plan:** if >30 min, status-page incident immediately
  ("Sign-in is temporarily unavailable; your data is safe and existing
  sessions are unaffected"); user email only if >4h (most users won't attempt
  login in a short window). Templates in Section 4.
- **Recovery time:** Supabase's. **Data loss:** none (auth state lives with
  Supabase and their PITR).

### 2.11 A worker deploys with a bug and processes bad data

- **Stop the bleeding:** roll back per 2.5 (dashboard rollback or
  `npx wrangler rollback`). If the bad code is in the consumer's queue path,
  also pause the affected queue first so messages aren't burned through the
  3-retry budget against buggy code.
- **Identify affected records:**
  1. Bound the window: deploy timestamps are in Workers & Pages → Deployments.
  2. Webhook-driven damage: replayable inputs are all in
     `webhook_events` (compound-audit) —
     ```bash
     npx wrangler d1 execute compound-audit --remote --json --command \
       "SELECT id, source, webhook_type, webhook_code, received_at FROM webhook_events
         WHERE received_at BETWEEN '<deploy>' AND '<rollback>' ORDER BY received_at"
     ```
  3. User-action damage: query `audit_log` for the window (RUNBOOK.md §5 has
     the per-user-timeline query), and use `updated_at BETWEEN <deploy> AND
     <rollback>` on the affected table to enumerate touched rows.
- **Repair options, in preference order:**
  1. **Targeted UPDATE** of the enumerated rows (write the fix as a script,
     test on dev DBs first: same command with `<db>-dev` + `--env dev`).
  2. **Re-sync from source of truth:** Plaid data → null the item cursor and
     resync (RUNBOOK.md §4B, dedup by `plaid_transaction_id` makes it safe);
     Paddle data → replay the window's events from the Paddle Dashboard (2.7 step 3).
  3. **Time Travel restore** (Section 3) — last resort; it rolls back *all*
     writes to that DB, not just the bad ones.
  4. After any repair that touched transactions/categories, bust caches: the
     repaired users' `profile:`/`gate:` keys plus rely on the dashboard-agg
     6h TTL, or touch each user via the app's normal mutation paths.
- **Never** "repair" `audit_log` rows — append-only, hash-chained, SEV-1 rule.

### 2.12 A D1 migration runs on production and fails mid-way

Context: `npm run migrate` applies pending `src/db/migrations/*.sql` files in
filename order, routing by the `-- Apply to: compound-<db>` comment, and
records each **fully applied file** in that DB's `schema_migrations` table.
D1 does not guarantee a multi-statement file applies atomically — a file can
half-apply (e.g. table created, index failed) **without** being recorded.

- **Detection:**
  ```bash
  npm run migrate:status          # applied vs pending, prod
  npx wrangler d1 execute <db> --remote --command \
    "SELECT sql FROM sqlite_master WHERE name IN ('<new_table>','<new_index>')"
  ```
  Symptom in the wild: `no such column` / `no such table` errors from the
  worker that expected the new schema (the 2026-05-23 drift incident).
- **Recovery:**
  1. Don't deploy (or roll back) worker code that depends on the failed
     migration — schema must lead code.
  2. Inspect what actually applied (the `sqlite_master` query above, per
     object the migration creates).
  3. Make the migration file **re-runnable** against the partial state: add
     `IF NOT EXISTS` / guard clauses for the parts that already applied, or
     split the remainder into a new `NNNNb_*.sql` file with the same
     `-- Apply to:` comment.
  4. Re-run `npm run migrate` — already-recorded files are skipped; the fixed
     file applies the remainder and gets recorded.
  5. Apply the same fix to dev (`npm run migrate:dev`) — both envs must end
     identical (see the parity audit query in RUNBOOK.md §3).
  6. Never "fix" by ad-hoc DDL outside a migration file — that recreates the
     drift problem.
- **Recovery time:** ~15–30 min. **Data loss:** none (migrations are
  additive; no destructive statement should run before its guards).

### 2.13 Rate-limiter KV keys corrupted (endpoints un-rate-limited)

- **How it fails:** `rateLimitKv` stores JSON windows at `rl:<key>`. A
  corrupted value fails `JSON.parse` → treated as a fresh window → **fails
  open** (the request is allowed and the counter resets). Mass corruption =
  those endpoints effectively un-rate-limited. (A KV *outage* is the opposite
  failure — see 2.8: uncaught throw, endpoints 500.)
- **Detection:** abuse symptoms, not errors — magic-link email volume spike
  (Resend dashboard / `email_events`), `auth.login_failed` bursts in
  audit_log (query in RUNBOOK.md §5 Step 2), Plaid refresh-balance cost spike
  (cost alerts cron). Inspect a key directly:
  ```bash
  npx wrangler kv key list --binding=KV_CACHE --prefix "rl:" --remote
  npx wrangler kv key get  --binding=KV_CACHE "rl:<key>" --remote   # must be {"count":N,"resetAt":<ms>}
  ```
- **Remediation:**
  1. Delete the corrupted keys (they self-heal on the next request — each
     entry has a short `expirationTtl` anyway, so blanket deletion of the
     `rl:` prefix is safe and cheap):
     ```bash
     npx wrangler kv key delete --binding=KV_CACHE "rl:<key>" --remote
     ```
  2. The **hard backstop already exists**: the Cloudflare WAF rate rule
     (deployed by `scripts/deploy-cf-security.mjs`) is the atomic ceiling and
     is unaffected by KV state. Verify it's active: Dashboard →
     makeitcompound.com zone → Security → WAF → Rate limiting rules.
  3. Under active abuse, tighten/add a WAF rule on the abused path (zone →
     Security → WAF) rather than trusting KV.
- **Recovery time:** minutes. **Data loss:** none (rate counters are
  disposable by design — KV limiter is documented as defense-in-depth only).

---

## Section 3 — Data Recovery

### D1 point-in-time recovery (Time Travel — 30 days)

Every D1 database has automatic Time Travel: restore to any point in the last
**30 days**. This is the primary backup. There are no other D1 backups.

```bash
# Find the restore point / bookmark:
npx wrangler d1 time-travel info compound-core
npx wrangler d1 time-travel info compound-core --timestamp=2026-06-08T12:00:00Z

# Restore (DESTRUCTIVE — replaces current state; writes after the point are gone):
npx wrangler d1 time-travel restore compound-core --timestamp=2026-06-08T12:00:00Z
# or --bookmark=<id>
```

Before restoring: enable maintenance mode (2.1 step 1), note the current
bookmark (`time-travel info` with no timestamp) so you can roll *forward* again
if the restore was a mistake, restore, verify row counts + a spot query, clear
maintenance, run reconcile.

### R2 cold archives

Gzipped NDJSON in the `compound-files` bucket, written by the 02:00 UTC cron,
durable beyond Time Travel's 30 days:

| Prefix | Contents | Hot window before archive |
|---|---|---|
| `archives/audit/<YYYY>/<MM>/` | audit_log | 90 days |
| `archives/webhooks/<YYYY>/<MM>/` | webhook_events | 90 days |
| `archives/email-events/<YYYY>/<MM>/` | email events | 90d (bounces/complaints 1y) |
| `archives/coach-access/<YYYY>/<MM>/` | coach_access_log | 90 days |
| `archives/transactions/<userId>/<month>` | transactions | 24 months |

Read back: `npx wrangler r2 object get compound-files <key> --file out.ndjson.gz`
then gunzip. The transactions export endpoint already falls back to R2
transparently for old months (`lib/transactions/archive-fallback.ts`).

### What is permanently unrecoverable (the honest gaps)

If a D1 database is lost **beyond the 30-day Time Travel window** (e.g.
account-level catastrophe), the gaps are:

- **compound-ledger:** raw transactions are re-importable from Plaid (below),
  and >24-month history is in R2 — but everything **users added on top** —
  category assignments, splits, notes, manual transactions, transfer pairings,
  `excluded_from_rate` flags — exists only in D1. **Gone.**
- **compound-core:** Plaid **access tokens are unrecoverable** (encrypted,
  D1-only) — every user re-links every bank. Profiles partially rebuild from
  Supabase auth (id + email) and subscriptions rebuild from Paddle (Merchant
  of Record retains billing records), but budgets, categories, rules, goals,
  debts, households, coach rosters: gone.
- **compound-sessions:** **no R2 archive exists** for coach notes, messages,
  action items, or proposals. Time Travel is the only copy. This is the
  weakest-covered data we hold; treat it as a known risk (or add it to the
  archiver).
- **compound-audit:** rows in the 0–90-day hot window are D1-only; older is in
  R2. A loss creates a permanent, documented gap in the hash chain — record
  it, never reconstruct it.
- **compound-notifs / compound-cache:** disposable (30-day retention /
  rebuildable from Plaid Enrich).

### Recreating a database from schema files

If a DB must be rebuilt from source (not a Time Travel restore), recreate it by
exec'ing its base `src/db/schema/<db>.sql` file and THEN running the migrations
(`npm run migrate` / `:dev`) — the **run-migrations** path. Do NOT use the
mark-applied-without-running shortcut (`migrate:seed`): for `compound-core` it
leaves `accounts.home_value_*` + `idx_accounts_home_value_autosync` **absent**,
because migration 0082 rebuilds `accounts` via `INSERT INTO accounts_new SELECT
* FROM accounts`, and that `SELECT *` blocks folding 0106's columns into
`core.sql` (the one allow-listed drift in `__tests__/db/schema-drift.test.ts`).
The run-migrations recreate replays 0082's rebuild → 0106's ALTER and yields the
full 22-column `accounts`; `migrate:seed` does not.

### Re-importing transactions from Plaid (ledger lost)

1. Restore/recreate the `compound-ledger` schema
   (`src/db/schema/ledger.sql` + ledger migrations) if the DB itself is gone.
2. Null every item's cursor so the next sync does a full historical pull:
   ```bash
   npx wrangler d1 execute compound-core --remote --command \
     "UPDATE plaid_items SET cursor=NULL, last_error=NULL, last_error_at=NULL WHERE status!='disconnected'"
   ```
3. Reconcile + drain:
   ```bash
   curl -X POST https://makeitcompound.com/api/jobs/reconcile -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
   curl -X POST https://makeitcompound.com/api/jobs/process   -H "Authorization: Bearer $JOBS_TRIGGER_SECRET"
   ```
4. **Limits:** Plaid returns up to **24 months** of history, and less at many
   institutions (institution-dependent; some give 90 days). History older than
   24 months comes from the R2 transaction archives instead. Re-imported
   transactions arrive **uncategorized** apart from what rules + AI
   re-categorization assign — user-made corrections do not come back.

### Supabase (auth)

Point-in-time recovery per the Supabase plan, coordinated through Supabase
support. App data in D1 is independent.

---

## Section 4 — Communication

### Status page

Better Stack status page is live at **https://status.makeitcompound.com**
(uptime monitors: health probe prod + dev, homepage/login/pricing functional).
Post incidents from the Better Stack dashboard → Status pages → create
incident. Structure every update as: *what's affected → what's NOT affected →
next update time*. Example:

> **Investigating — Bank sync delayed.** New transactions are not currently
> importing. Your existing data, budgets, and sign-in are unaffected. Next
> update by HH:MM UTC.

For login-affecting incidents also set the in-app maintenance flag (2.1) so
users get a clean banner instead of errors.

### When to email users

- **Status page:** any user-visible degradation, immediately.
- **Email (Resend, from noreply@makeitcompound.com):** when data is
  unavailable or wrong for **>30 minutes**, or whenever user action is needed
  (e.g. re-link a bank). Scope the recipient list to affected users — active
  subscriber IDs query is in RUNBOOK.md §1. Caveat: if the incident is Resend
  itself, email is unavailable — status page is the only channel.
- **Security incidents:** notification thresholds and timelines are governed
  by [SECURITY.md §5](../SECURITY.md), not this section.

### Incident email template

```
Subject: [Compound] Service issue on <date> — <one-line summary>

Hi <first name>,

Between <start> and <end> UTC on <date>, <plain-language description of what
was affected — e.g. "new bank transactions did not import">.

What this meant for you: <concrete user impact — e.g. "transactions from
<window> may have appeared up to X hours late. No data was lost, and your
budgets and balances are now correct.">

What you need to do: <"Nothing — everything has caught up automatically." OR
the exact action, e.g. "Re-connect your <institution> account from
Settings → Accounts.">

What happened and what we've changed: <one honest paragraph — cause and the
prevention step. No euphemisms.>

Your money data is never used for anything but showing it to you, and this
incident did not involve any unauthorized access.

— David
Make It Compound
status.makeitcompound.com
```

---

## Section 5 — Post-Incident

### Recording the incident

- **Do NOT hand-INSERT into `audit_log`** — it is hash-chained; a manual row
  written outside `writeAuditLog` breaks the chain (the exact failure mode of
  the 2026-06-04 incident, in reverse). Operational actions you take through
  the app's admin surfaces are audit-logged automatically; actions taken via
  wrangler are recorded in the incident report file instead.
- **File the incident report** at `docs/incidents/YYYY-MM-DD-<slug>.md`
  (create the directory on first use) with: timeline (UTC, every action +
  command run), detection signal, root cause, user impact + data-loss window,
  communications sent, and follow-ups. The verification evidence (queries you
  ran, row counts) goes in the report verbatim.

### Review checklist (within one week)

1. **Detection:** did we find out from monitoring or from a user? If a user:
   add the missing Better Stack monitor / Sentry alert / cron-failure signal.
2. **Runbook accuracy:** did any step here not match reality? Fix this file in
   the same PR as the incident report (docs never lag — CLAUDE.md rule).
3. **Audit chain:** confirm integrity after any incident that touched
   compound-audit:
   `npx wrangler kv key get --binding=KV_CACHE "metrics:auditChainIntegrity" --remote`
   — `ok:false` is a SEV-1 of its own.
4. **Drift check:** `npm run migrate:status` + `npm run migrate:status:dev`
   clean; health endpoint green; Paddle webhook endpoint error rate back to 0
   (vendors.paddle.com → Notifications); queue backlogs at 0 (Dashboard → Queues).
5. **Known gaps:** if the incident exposed one of the documented gaps
   (no sessions-DB archive, no email-queue DLQ, single auth provider), decide
   explicitly — fix it or re-accept it in the report. Don't let it be
   rediscovered next incident.

### Where reports live

`docs/incidents/` in this repo (private). Reference the report from the status
page's postmortem entry if the incident was public-facing. Security incidents
additionally follow the evidence + notification process in
[SECURITY.md §4–5](../SECURITY.md).
