# 02 · Infrastructure

Every Cloudflare resource, how the two workers are wired, what runs async, and how it
all gets deployed. Read alongside `wrangler.jsonc` (main) and `wrangler.consumer.jsonc`
(consumer) — this doc is the annotated map of those two files.

---

## 1. The two workers

| | Main worker | Consumer worker |
|---|---|---|
| Config | `wrangler.jsonc` | `wrangler.consumer.jsonc` |
| Entry | `.open-next/worker.js` (OpenNext build) | `src/workers/queue-consumer.ts` (hand-written) |
| Name (prod/dev) | `make-it-compound` / `make-it-compound-dev` | `make-it-compound-consumer` / `-consumer-dev` |
| Route (prod) | `makeitcompound.com` (custom domain) | `consumer.makeitcompound.com` |
| Job | Serve all HTTP (RSC, Server Actions, `/api/*`) | Drain queues, run crons, host DOs + Workflows |
| CPU limit | `cpu_ms: 15000` | (default) |
| Placement | `smart` | — |

They talk to each other through **service bindings**:

- Main → Consumer: binding **`CONSUMER`** (used to reach the `NotificationHub` DO and to
  trigger work).
- Consumer → Main: binding **`MAIN_APP`** (the cron calls `/api/jobs/*` on the main
  worker for any logic that needs the Next.js/OpenNext runtime context, authed with
  `JOBS_TRIGGER_SECRET`).

---

## 2. Bindings (both workers)

These are bound on **both** workers unless noted. Exact binding names matter — code reads
`env.<BINDING>`.

### D1 databases (6)

| Binding | DB (prod) | Holds |
|---|---|---|
| `DB_CORE` | `compound-core` | profiles, accounts, categories, subscriptions, budget setup + per-method tables, goals/debts, plaid_items, households, notification prefs, MFA, sessions |
| `DB_LEDGER` | `compound-ledger` | transactions, monthly summaries, transfer pairs, account holdings (the shardable, fastest-growing data) |
| `DB_AUDIT` | `compound-audit` | hash-chained `audit_log`, webhook_events, email_events/counters, cost_alert_history, failed_webhooks |
| `DB_SESSIONS` | `compound-sessions` | coach↔client interaction: session_notes, client_invitations, action items, messages, goal proposals, meeting cadences, assignments |
| `DB_CACHE` | `compound-cache` | merchant_intelligence (+audit), fund_metrics (+audit) — rebuildable derived data, kept out of core's 10 GB runway |
| `DB_NOTIFS` | `compound-notifs` | the `notifications` feed (also mirrored in core for some reads) |

> **Why six and not one.** core has a ~10 GB practical runway; the highest-volume data
> (transactions) is isolated in `ledger` so it can be **sharded** without touching core.
> Coach tables live in `sessions` to preserve core's headroom. `cache` and `notifs`
> hold rebuildable/high-churn data. There is **no cross-DB cascade** — see
> [04-data-model.md](04-data-model.md).

Per-env naming: prod uses the plain name; dev appends `-dev`. The `database_id`s are in
the wrangler files (and mirrored into `vars` as `DB_*_ID` for the few code paths that
query D1 by id over the REST API).

### Other stateful bindings

| Binding | Type | Resource | Purpose |
|---|---|---|---|
| `KV_CACHE` | KV | one namespace | Profile cache, categories, dashboard aggregates, wealth-building, coach directory, recurring, gate cache, maintenance flag, rate-limit counters, mobile version pins |
| `R2` | R2 | `compound-files` | User files: avatars, exports, generated PDFs, R2 cold-storage archives |
| `NEXT_INC_CACHE_R2_BUCKET` | R2 | `make-it-compound-opennext-cache` | OpenNext incremental/ISR cache (framework-managed). 30-day R2 lifecycle rule (`expire-stale-cache-30d`, added 2026-07-14) garbage-collects orphaned entries — cache keys include the build id, so every deploy strands the previous build's objects; revalidation overwrites live entries and resets their age, so only dead entries expire. Deleting an entry is always safe (next visit re-renders). |
| `VECTORIZE` | Vectorize | `compound-embeddings` (dev: `-dev`) | Per-user TRANSACTION embeddings for AI retrieval (user-isolated by metadata userId filter). Dev bound to the PROD index until 2026-07-14 |
| `VECTORIZE_CONTENT` | Vectorize | `compound-content` (dev: `-dev`, mirrored) | Public Sanity content embeddings (blog/resources/courses) for `/blog` search. MAIN WORKER ONLY. Split from `compound-embeddings` 2026-07-14 so the unauthenticated `/api/search` queries an index holding no user data |
| `AI` | Workers AI | — | LLM + embedding inference, routed through the AI Gateway (`AI_GATEWAY_URL`) |
| `IMAGES` | Images | — | On-the-fly image transforms (main worker only) |
| `FLAGS` | Flagship | app `3eaec252…` | Feature flags |
| `ANALYTICS` | Analytics Engine | `compound_events` (`_dev`) | Product + ops event metrics |
| `ASSETS` | Assets | `.open-next/assets` | Static assets (main worker only) |
| `CONSUMER` / `MAIN_APP` | Service | the other worker | Cross-worker calls (see §1) |
| `EMAIL_SEND` | Email Sending | zone `makeitcompound.com` | Cloudflare Email Sending (beta, both workers) — digest mail + admin alerts with Resend fallback; see the provider split in [specs/background-jobs-and-workers.md](../../specs/background-jobs-and-workers.md) |

### Queue producer bindings (main + consumer both produce)

`PLAID_QUEUE`, `BILLING_QUEUE`, `EMAIL_QUEUE`, `FANOUT_QUEUE`, `SYNC_TRIGGER_QUEUE`.

### Workflow + Durable Object bindings

- `WORKFLOW_PLAID_ONBOARDING` → `PlaidOnboardingWorkflow`
- `WORKFLOW_ACCOUNT_DELETION` → `AccountDeletionWorkflow`
- `NOTIFICATION_HUB` → `NotificationHub` (Durable Object class; defined in the consumer,
  reached from main via the `CONSUMER` service binding)

### Notable `vars` (non-secret config, in `wrangler.jsonc`)

`ENVIRONMENT=production`, `ADMIN_EMAIL`, `PLAID_ENV=production`,
`PLAID_INVESTMENTS_ENABLED=true`, `PLAID_RECURRING_ENABLED=true`, `HOME_VALUE_ENABLED=true`,
`PADDLE_ENV=production`, all the `PADDLE_*_PRICE_ID`s, `AI_GATEWAY_URL`,
`VAPID_PUBLIC_KEY`, the Resend Topic IDs, the public Supabase/Sanity/Turnstile keys, and
the `DB_*_ID`s. Secrets (Paddle/Plaid/Resend/encryption/JWT keys, `JOBS_TRIGGER_SECRET`,
VAPID private key, FCM JSON, etc.) are set via `wrangler secret put` and validated at
boot by `schemas/env.ts`. The complete env-var catalog with semantics is in
[CLAUDE.md](../../CLAUDE.md) "Environment Variables".

---

## 3. Queues

Five work queues plus one dead-letter queue. All consumed by the consumer worker.

| Queue | Produced by | Batch / timeout | Consumer handler | Purpose |
|---|---|---|---|---|
| `compound-plaid-queue` | Plaid webhooks, initial-link, reconcile cron | 10 / 5s | `handlePlaidBatch` | Plaid transaction/balance/recurring sync (`lib/plaid/sync`) |
| `compound-billing-queue` | Paddle webhook handler | 10 / 5s | billing batch | Apply billing events (subscription lifecycle, seats) off the request path |
| `compound-email-queue` | Anything sending email | 25 / 10s | `sendQueuedEmail` | Drains queued transactional/lifecycle email via Resend |
| `compound-fanout-queue` | Notification fanout producer | 25 / 5s | `handleFanoutBatch` | Fan a single event out to many recipients (coach→clients, household) |
| `compound-sync-trigger-queue` | `enqueueSync` | 50 / 2s | `handleSyncTriggerBatch` | Low-latency "wake up and drain pending sync jobs" signal (replaced the old `*/2` cron) |
| `compound-dlq` | (failed messages) | 25 / 10s | DLQ handler | Dead-letter inspection/retry; surfaced to `/admin/orphaned-items` for Plaid |

`max_retries: 3` on each (dev block shows it explicitly). The handler dispatch lives in
the consumer's `queue()` switch (`src/workers/queue-consumer.ts`), keyed on the queue
name (with the `-dev` suffix stripped so one case matches both envs).

```
Plaid webhook ─► PLAID_QUEUE ─┐
Paddle webhook ─► BILLING_QUEUE├─► queue-consumer.ts queue() ─► lib/<domain> ─► D1/KV/R2
email senders ─► EMAIL_QUEUE   │        │ ack / retry(≤3) / → DLQ
notif fanout  ─► FANOUT_QUEUE  │        ▼
enqueueSync   ─► SYNC_TRIGGER ─┘   NotificationHub DO (realtime invalidation)
```

---

## 4. Cron jobs

Cron triggers were **consolidated into five wrangler slots**; the `scheduled()` handler
in `src/workers/queue-consumer.ts` dispatches each. Adding new daily/weekly/monthly work
means extending the `0 9 * * *` switch — **not** adding a new wrangler cron entry.

| Slot (UTC) | Fires | What runs |
|---|---|---|
| `0 2 * * *` (daily 02:00) | `runDailyCron(env)` | Daily archive sweep + cost monitoring (Plaid per-account cost, household margin, home-value cost tripwires) |
| `0 9 * * *` (daily 09:00) | dispatcher | **Every day:** trial-email sequence, winback (7d/30d post-cancel), annual renewal reminder (T-30d), coach-lead nurture drip (day 0/3/7/14/21), applied-but-no-plan coach re-engagement drip (day 3/10/21). **+ service-binding calls back to main:** reap-entitlements (revoke Plaid for lapsed users), reconcile-seats. **Day-of-month 1:** monthly report cron + home-value refresh. **Weekday-keyed:** Sun = weekly digest; Mon = stale-item detector + weekly budget score + dormant-account sweep; Wed = nudge; Fri = wins. |
| `0 * * * *` (hourly) | `runMeetingCadenceCron` + hard-delete | Pre-session brief email (~24h before a coach session) + drain accounts whose 7-day deletion grace expired (calls `/api/jobs/hard-delete` on main, which starts the `AccountDeletionWorkflow`) |
| `*/30 * * * *` | reconcile | Self-heal the webhook-driven Plaid pipeline (re-claims stuck `processing` rows, re-fires drains) via `/api/jobs/reconcile` on main |
| `*/5 * * * *` | export drain | Drain the `data_exports` queue via `/api/jobs/process-exports` on main |

Cron source files live in `src/workers/cron/` (one per job): `daily.ts`,
`meeting-cadence.ts`, `stale-items.ts`, `dormant-accounts.ts`, `weekly-score.ts`,
`nudge.ts`, `wins.ts`, `weekly-digest.ts`, `monthly-report.ts`, `trial-emails.ts`,
`winback.ts`, `renewal-reminder.ts`, `coach-nurture.ts`, `coach-reengagement.ts`, plus support drains (`enrich-drain.ts`,
`fund-metrics-drain.ts`, `vectorize-backfill.ts`, `fanout-producer.ts`,
`cost-alerts.ts`, `audit-integrity.ts`, `alert-email.ts`, `heartbeat.ts`).

> **Why the 09:00 dispatcher exists:** every new feature was adding a cron entry. They're
> funnelled through one slot that reads day-of-week / day-of-month from
> `controller.scheduledTime` (not `new Date()`, so a late firing still maps to the right
> calendar day) and runs the relevant jobs with `Promise.allSettled` so one failure
> doesn't abort the rest.

---

## 5. Durable Object — `NotificationHub`

`src/workers/notification-hub.ts`. **One instance per user** (id derived from user id).
Responsibilities:

- Holds the user's open WebSocket(s) for the in-app **notifications bell** and
  **realtime cache-invalidation** signals.
- When a mutation should refresh a client (new transaction, budget change, coach
  message), the producing code pokes that user's hub, which pushes an invalidation
  message; web (TanStack/SWR) and mobile (TanStack Query) refetch.
- Native/web push fan-out (FCM + VAPID Web Push) is complemented here and in
  `push-delivery.ts`.

Reached from the main worker over the `CONSUMER` service binding; both clients connect
to it via WebSocket. Behavioral contract: [specs/notifications-and-realtime.md](../../specs/notifications-and-realtime.md).

---

## 6. Workflows (durable, multi-step)

Cloudflare Workflows give durable execution with automatic retry/checkpointing — used
where a long, multi-step process must survive worker restarts.

| Workflow | File | Steps (high level) |
|---|---|---|
| **PlaidOnboardingWorkflow** | `src/workers/workflows/plaid-onboarding.ts` | After a first bank link: pull accounts → backfill historical transactions → categorize → sync recurring streams → warm caches → notify. Durable so a slow initial sync can't be lost. |
| **AccountDeletionWorkflow** | `src/workers/workflows/account-deletion.ts` | After the 7-day soft-delete grace: explicit deletes across all six DBs (no cascade), R2 cleanup, archival, while **retaining `audit_log` by design**. |

Started via their bindings (`WORKFLOW_PLAID_ONBOARDING`, `WORKFLOW_ACCOUNT_DELETION`).
Deeper walk-throughs: [07-domains-and-flows.md](07-domains-and-flows.md) and
[docs/workflows.md](../workflows.md).

---

## 7. Build & deploy

- **Build:** `opennextjs-cloudflare build` compiles the Next.js app into `.open-next/`
  (the worker + assets). `next.config.ts` / `open-next.config.ts` configure the
  incremental cache (R2-backed) and runtime. `scripts/swap-build-env.mjs` swaps
  `.env.production.local` per target so the build embeds the right env.
- **Migrations first.** `scripts/migrate.mjs` applies pending `src/db/migrations/*.sql`,
  routing each file to the right DB via its `-- Apply to: compound-<db>` header comment,
  tracking applied files in a `schema_migrations` table per DB (idempotent). Run
  `npm run migrate` (prod) **and** `npm run migrate:dev` for a full deploy.
- **Deploy order:** migrate → main worker → consumer worker, per env. Always
  `Remove-Item -Recurse -Force .open-next` between dev↔prod targets (stale `next-env.mjs`
  causes a duplicate-export esbuild error). The authoritative, copy-paste sequence is in
  [CLAUDE.md](../../CLAUDE.md) "Deploy Procedure" — follow it, don't paraphrase.
- **Maintenance mode:** `npm run maintenance:on/off` toggles the KV key
  `app:maintenance:active`; middleware then serves a 503 page to app/portal routes
  (owner bypass via `?mic-bypass=<MAINTENANCE_BYPASS_TOKEN>`).

## 8. Zone-level edge services (Cloudflare dashboard, not in-repo)

The `makeitcompound.com` zone is on the Enterprise plan (2026-07-14). Zone-side
config that affects app behavior but lives outside this repo:

- **WAF / rate-limit rules + Logpush** — HTTP-request and firewall-event logs
  ship to the private `compound-logs` R2 bucket (90-day lifecycle); retention
  documented in [docs/data-retention.md](../data-retention.md) and ISO policy 14.
- **Zaraz (enabled 2026-07-14)** — currently manages NO tools; kept enabled as
  the future home for any marketing pixels (GA4/ads/social) so they run
  server-side at the edge instead of adding client JS + CSP hosts. Auto-inject
  must stay scoped to the marketing zone via a Configuration Rule (disable
  Zaraz on `/app*`, `/coach*`, `/admin*`, `/api*`, `/auth*`, `/studio*`) — the
  portal has no Zaraz-manageable tags, and an unscoped injection adds a script
  to every authenticated page for nothing. CSP needs no code change: Zaraz
  appends its own nonce to the portal's nonce CSP and leaves the marketing
  CSP's `'unsafe-inline'` policy untouched (it only adds a nonce when one is
  already present or `'unsafe-inline'` is absent — adding one otherwise would
  disable `'unsafe-inline'` and break cached static pages). Zaraz's script and
  event beacon are same-origin (`/cdn-cgi/zaraz/*`), covered by `'self'`.
  The in-page third-party scripts (Paddle.js, ProfitWell, HubSpot chat) can
  NOT move to Zaraz — Paddle/ProfitWell snippet checkers grep the raw HTML and
  the checkout/Retain/chat widgets need the in-page SDKs.

Next: [03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) — what happens
on a single request.
