# Background Jobs & Workers

## Purpose

Two deployed Cloudflare Workers run this app: the **main worker** (Next app) and
the **consumer worker** (queues, crons, Durable Objects, workflows). All async
work — Plaid sync, email, notifications, retention, cost alerts, AI narratives —
runs off the request path so user requests never block.

## Invariants

- **Two workers; shared secrets/bindings go on BOTH.** Anything the consumer needs
  (`RESEND_API_KEY`, `DATA_ENCRYPTION_KEY`, Plaid creds, `JOBS_TRIGGER_SECRET`,
  `FCM_SERVICE_ACCOUNT_JSON`, D1/KV/Queue bindings) must be set on the consumer
  worker too. `lib/plaid/sync.ts` runs in the consumer.
- **Deploy the consumer AFTER the main worker for the same env** (CLAUDE.md deploy
  procedure). Forgetting the consumer leaves sync running old code.
- **Transaction sync never blocks a user request.** Plaid webhooks enqueue to
  `PLAID_QUEUE`; the consumer auto-fires and calls `lib/plaid/sync` directly. There
  is no cron polling for transactions.
- **Webhook processing is idempotent.** Raw payloads are stored before processing;
  duplicates process once (`webhook_events` dedup). Failed webhooks retry 3× then
  move to `failed_webhooks` (compound-audit) with an admin alert.
- **Every queue dead-letters to `compound-dlq` — a message is never silently
  dropped.** All five primary consumers (`plaid`, `billing`, `email`, `fanout`,
  `sync-trigger`) set `max_retries: 3` + `dead_letter_queue: "compound-dlq"`
  (`compound-dlq-dev` in dev). The DLQ consumer (`handleDeadLetterBatch` in
  `src/workers/queue-consumer.ts`) logs to Sentry, emits a `queue.dead_letter`
  metric, and writes a `queue_message_dead_lettered` audit row to compound-audit
  carrying the full payload for manual replay. A new queue MUST declare a
  `dead_letter_queue` in `wrangler.consumer.jsonc`.
- **`/api/jobs/*` is the reconciliation path, not the primary path.** It drains the
  `transactions_sync_queue` D1 table for stuck/stale jobs. It is bearer-gated by
  `JOBS_TRIGGER_SECRET` (set on BOTH workers; consumer calls the main worker's
  reconcile route via the `MAIN_APP`/`MAIN_APP` service binding).
  - **Stale-item re-enqueue backs off for no-cursor items (2026-06-24, cost).**
    `reconcileStaleItems` re-pulls active items past a staleness threshold, but a
    cursor-less item re-runs `initialSync` (the full 24-month `/transactions/get`
    + Enrich). To stop a genuinely-stuck item re-pulling the whole history every
    6h: never-synced items (`last_synced_at IS NULL`) keep the prompt 6h backstop,
    healthy items (cursor present) use 6h, but an item that ATTEMPTED a sync
    (stamped) yet still has `cursor IS NULL` backs off to 24h
    (`STALE_NO_CURSOR_THRESHOLD_MIN`).
- **The Plaid webhook-silence alert is production-only.** `checkPlaidWebhookSilence`
  (in `lib/queue/reconciliation.ts`, run by the every-30-min reconcile cron) emails
  `ADMIN_ALERT_EMAIL` when no Plaid webhook has landed in `WEBHOOK_SILENCE_THRESHOLD_MIN`
  (180). It early-returns unless `PLAID_ENV === "production"`: the dev consumer runs
  the same cron with the same `ADMIN_ALERT_EMAIL` but `PLAID_ENV=sandbox` (no real
  webhook traffic), so without the gate it fired a duplicate, meaningless alert next
  to the prod one (2026-06-15).
- **Crons are bounded per invocation.** Batch caps (e.g. archive 200 groups/run,
  weekly-score `BATCH=200`) protect the worker CPU budget; backlogs drain over
  multiple ticks. Lifting a cap multiplies AI/email cost — make the per-user work
  lazy first (see [ai-features.md](ai-features.md)).
- **Cost/retention alerts fire at most once per `(metric, threshold, month)`** via
  the `cost_alert_history` dedup ledger (compound-audit). Resetting = deleting the
  row.

## Components

### Consumer worker (`wrangler.consumer.jsonc`)
- `src/workers/queue-consumer.ts` — drains `PLAID_QUEUE` (sync + auto-categorize)
  and the email queue. Wrapped in `@sentry/cloudflare withSentry`.
  - **Email-send dedup + frequency cap (2026-06-24, cost).** The deferrable
    mail path is at-least-once (Queue `message.retry`), and the dedup
    `notification_log` row is written by the PRODUCER before enqueue — so a
    retry after a successful-but-unobserved send used to re-send. `sendQueuedEmail`
    now passes a deterministic Resend `Idempotency-Key` (`<type>:<recipient>:<disc>`,
    Resend dedups for 24h), so a retry is a no-op. It also enforces a per-recipient
    daily ceiling on NON-transactional mail (`MARKETING_DAILY_CAP` = 3, KV counter
    `email_daily:<recipient>:<day>`) — caps fan-out/activity storms and protects
    deliverability; transactional lifecycle notices are exempt. The Resend plan
    limit + 95% kill switch are single-sourced in
    [lib/email/plan-limit.ts](../lib/email/plan-limit.ts) (shared with the
    cost-alert cron's 80% warning).
- `src/workers/notification-hub.ts` — `NotificationHub` Durable Object (one per
  user). See [notifications-and-realtime.md](notifications-and-realtime.md).
- `src/workers/push-delivery.ts` — native push dispatch.
- `src/workers/fanout.ts` + `src/workers/cron/fanout-producer.ts` — fanout queue.
- `src/workers/workflows/account-deletion.ts`,
  `src/workers/workflows/plaid-onboarding.ts` — Cloudflare Workflows (durable,
  multi-step). **Per-step rundown:** [docs/workflows.md](../docs/workflows.md).

### Crons (`src/workers/cron/`)
- `daily.ts` — `runDailyCron` at **02:00 UTC**: `archiveOldTransactions`,
  retention sweeps, `checkD1Sizes`, Plaid orphan detection,
  `notifyCoachesWithoutSubscription`, cost checks. (One pass, no separate retention
  worker.)
  - **D1 ANALYZE is targeted + tiered (2026-06-24, cost).** A whole-DB `ANALYZE;`
    re-samples every index on every table and D1 won't authorize
    `PRAGMA analysis_limit` to cap it, so `refreshD1QueryPlanner` now ANALYZEs
    specific tables: core (full, bounded) + `webhook_events` WEEKLY; the
    unbounded giants `transactions` (ledger) + `audit_log` (audit) MONTHLY (first
    Sunday); cache/sessions/notifs are SKIPPED (churny, planner-insensitive).
  - **The archive backlog `COUNT(*)` is skipped in steady state (2026-06-24).**
    `archiveOldTransactions` only runs the unbounded GROUP-BY count when the
    candidate scan hit the cap (`groups.length >= TRANSACTION_ARCHIVE_MAX_GROUPS`);
    otherwise that scan already saw the whole backlog and remaining is derived.
- `cost-alerts.ts` — `checkCostThresholds`, `checkHouseholdPlaidCost`
  (count-based >20/household early warning), `checkHouseholdMargin` (2026-06-24,
  **margin-based**: estimates each household's Plaid $/mo from its product mix —
  base + recurring on every account, + investments on investment accounts — and
  alerts on households whose cost reaches their net subscription revenue, i.e.
  the ones actually LOSING money, not just the big ones; cost model + net-revenue
  denominator overridable via `PLAID_COST_PER_ACCOUNT`/`NET_REVENUE_PER_SUB_USD`),
  `detectZeroAccountItems` (subscription-agnostic daily sweep for active Plaid
  Items with zero accounts — re-link zombie husks billed for nothing, files them
  into `plaid_orphaned_items` status `'zero_accounts'`; closes the gap where the
  orphan detector only caught cancelled users — see
  [plaid-integration.md](plaid-integration.md)),
  `checkArchiveStall` (alerts when the nightly ledger archive stalls 2+
  nights against a backlog, or its `metrics:archiveHealth` KV record goes
  48h+ stale — a stalled archive otherwise looks like organic ledger growth),
  and `checkReaperHealth` (alerts when the entitlement reaper's
  `metrics:reaperHealth` KV record — written by `runEntitlementReaper` on the
  main worker — goes 48h+ stale, i.e. the daily reap dispatch broke, or the
  last run reported revoke `failed > 0`; either way dead accounts resume
  accruing Plaid cost). Reads the reaper's self-reported result rather than
  re-deriving entitlement in SQL — the reaper centralizes `isEntitledToApp`
  (coach/household/sponsored-seat, some cross-DB).
- `weekly-score.ts` — weekly budget-health score (narrative is LAZY, not generated
  here).
- `nudge.ts` — mid-month nudge. The headline budget figure is **method-aware**
  (sourced from the resolved setup's `method_data`, not the legacy `budgets`
  table, which is Plan-Ahead-only): PYF → available-to-spend, envelope → funded
  total, zero-based → income assigned, 50/30/20 → spendable (needs+wants) share,
  plan-ahead → fixed+day-to-day+sinking. When no meaningful figure resolves
  (incomplete setup, income not declared, or custom — no single headline
  number), `nudgeOneUser` **skips the send entirely** (user stays eligible for
  next cycle) rather than email a contentless check-in. Reading `budgets` for
  every method showed PYF users "$X spent out of your $0 budget" (2026-06-24).
  `monthly-report.ts` — monthly report email + PDF. Per-category "over/under
  budget" labels render ONLY when the category has a budget (`budgetedCents >
  0`) — method users have no legacy `budgets` rows, so unconditionally labeling
  showed every category "over budget" (2026-06-24); the method narrative comes
  from `methodReportSummary`. Also
  renders a branded PDF (`renderMonthlyReportPdfHtml` → Browser Rendering REST via
  `lib/pdf/render.ts`) and stores it at `reports/{userId}/{month}.pdf` for the
  web/email/mobile download. Best-effort: needs `CLOUDFLARE_API_TOKEN` (Browser
  Rendering: Edit) on the consumer worker; when unset the PDF is skipped and the
  JSON + email still deliver. PDF presence is tracked separately from the JSON so a
  retry can backfill it.
  - **PDF render is gated on 30-day activity, lazy for everyone else
    (2026-06-24, cost).** Browser Rendering is the most expensive per-op CF
    service — a full Chromium render — so the cron eagerly renders the PDF ONLY
    for recently-active users (`isRecentlyActive`, the same gate the AI
    narrative uses); the bulk of the monthly fan-out fires no render on the 1st.
    Inactive users get the PDF rendered LAZILY on first download:
    `/api/reports/monthly/[month]/pdf` reads the stored report JSON, renders +
    caches to R2 on miss, and serves it (shared helper
    `renderAndStoreReportPdf` in [lib/reports/monthly.ts](../lib/reports/monthly.ts)).
    An inactive user who never downloads costs nothing.
  - **Forward-looking "safe to spend this month" rides INSIDE the report —
    there is no separate 1st-of-month job.** `assembleMonthlyReport` sets
    `safeToSpendCents = max(0, declared monthly income − non-stale recurring
    bills)` (reusing the KV-cached `getRecurringBillsForUser` + the shared
    `recurringMonthlyEquivalentCents` cadence math — no new scan), or null when
    income is unknown. It flows into the report JSON, the email (HTML + text),
    and the in-app bell body (which leads with the figure when present). Do NOT
    add a parallel safe-to-spend cron/notification — fold any change here.
- `trial-emails.ts`, `stale-items.ts`, `meeting-cadence.ts`, `wins.ts`,
  `enrich-drain.ts` (≤250/day), `fund-metrics-drain.ts`, `audit-integrity.ts`,
  `heartbeat.ts`, `alert-email.ts`.
- `dormant-accounts.ts` — `runDormantAccountSweep`, weekly (Monday 09:00 UTC,
  alongside stale-items). Targets a DISTINCT dormancy signal: Plaid Items stuck
  in `needs_reauth` >90d (`requires_reauth_at`) owned by an ACTIVE/trialing
  subscriber — a long-broken connection that bills per account but yields no
  fresh data (orthogonal to the reaper = churned users, stale-items = inactive
  users, orphan/zombie detectors = cancelled-user / zero-account husks). Uses
  `status`+`requires_reauth_at` (both in compound-core) so detection is one
  indexed read — never a cross-shard ledger query, and a HEALTHY quiet account
  (`status='active'`) is never touched. **DETECT-ONLY by default** — surfaces
  candidates to `plaid_orphaned_items` (status `'dormant_reauth'`) for admin
  review; `PLAID_DORMANT_PRUNE_ENABLED='true'` ADDS a one-time user
  reconnect-warning email (KV-deduped, 14d grace, reuses `bank_disconnect_warning`).
  The actual disconnect stays admin-confirmed via /admin/orphaned-items (revoke
  needs `getEnvAsync` on the MAIN worker — same constraint as the reaper), per
  the established "we do NOT auto-revoke" rule.
- `winback.ts` — `runWinbackCron`, daily in the 09:00 UTC dispatcher (Gap 5):
  re-engagement emails to paid-then-cancelled consumers at +1d ("Your Compound
  setup is saved"), +7d (AI-personalized check-in — one positive observation
  generated via Workers AI from the cancelled setup's stored method_data;
  generic fallback on AI failure or `ai_opt_out`), and +30d ("Still here if
  you need us" — final) via EMAIL_QUEUE (`type:"winback"`). Dedup via
  `notification_log` (`winback:<stage>:%`); resubscribed (status no longer
  `cancelled`), unsubscribed (`product_updates_enabled = 0`),
  household-covered, and deletion-scheduled users excluded. The +1d/+7d
  stages also send a native-push complement via `dispatchPushIfTokens`
  (Gap 12 — day 7 reuses the AI observation; no day-30 push; suppressed
  during local quiet hours; no-op unless `FCM_SERVICE_ACCOUNT_JSON` is set
  on the consumer worker). The daily 02:00 cron additionally archives cancelled coaches'
  `session_notes` to R2 at 90 days (`archiveCancelledCoachSessionNotes`).

### Main worker
- Forwards `warn`/`error` to Sentry via the `CONSUMER` service binding
  (`lib/log.ts`, tagged `source_worker:"main"`); `instrumentation.ts#onRequestError`
  routes Next server errors through that path. Direct `@sentry/nextjs` init is OFF
  (pulls `@sentry/node` + OpenTelemetry, which OpenNext can't bundle).
- **Error detail is preserved end-to-end.** `lib/log.ts#emit` captures the
  ORIGINAL thrown value before `redact()` runs (redaction flattens an `Error`
  to `{ name, msg }` and strips the stack in prod — fine for the tail line, but
  it must NOT be what reaches Sentry). The raw error is threaded to
  `forwardToSentry`/`forwardViaConsumer`, so every `error` produces a Sentry
  **Issue** titled with the real message and carrying the real stack — on BOTH
  workers. A non-`Error` thrown value still yields an Issue, titled
  `"<event>: <stringified value>"` rather than the bare event slug. The
  caller's `userId` field (id only — no PII) is attached as Sentry `user.id`
  for grouping/filtering. The redacted copy is still sent as `fields` so the
  Logs tab shows the error inline. Do not revert to reading `err` off the
  post-redaction `fields` — that was the bug where main-worker errors created
  no Issue at all and consumer Issues were titled with the event slug.

## Edge cases & rationale

- **"item not found" dead-letters** are skipped, not retried — orphaned Items from
  a failed initial link. See [plaid-integration.md](plaid-integration.md).
- **Client-side Sentry is live** — `instrumentation-client.ts` calls
  `Sentry.init(sharedSentryOptions)` (browser bundle is separate from the worker
  bundle, so no OpenNext esbuild conflict). Empty `NEXT_PUBLIC_SENTRY_DSN` makes
  it a no-op; `app/global-error.tsx` + per-segment `error.tsx` digests remain a
  fallback surface.
- **The 0xC0000409 prod deploy crash** during static gen is transient memory
  pressure — retry once with a clean `.open-next` (CLAUDE.md).

## Implemented by

- `wrangler.jsonc` (main), `wrangler.consumer.jsonc` (consumer) — bindings, crons,
  queues, DO + workflow declarations
- `src/workers/**` — all of the above
- `lib/log.ts` — Sentry forwarding; `lib/queue/` — queue + webhook-events helpers
- `app/api/jobs/*`, `app/api/plaid/webhook/route.ts` — enqueue + reconcile
- [docs/background-jobs.md](../docs/background-jobs.md),
  [docs/cold-start-and-worker-split.md](../docs/cold-start-and-worker-split.md),
  [docs/infrastructure.md](../docs/infrastructure.md)

## Tests

- `__tests__/` queue/cron/webhook suites (jest)
