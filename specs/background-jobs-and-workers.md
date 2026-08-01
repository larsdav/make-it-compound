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
  - **`reenqueueStuckEvents` is a backstop, never a second sync trigger
    (2026-07-27).** It re-enqueues any `webhook_events` row left at
    `received`/`processing` past `STUCK_EVENT_THRESHOLD_MIN` (30 min) that
    carries an `item_id` — so ANY webhook code whose handler forgets to
    resolve its own event silently becomes a full `/transactions/sync` 30–50
    min later. Both leaks are now closed at the source (see
    [plaid-integration.md](plaid-integration.md) §Invariants), and this pass
    additionally SKIPS items with no `plaid_items` row, resolving those events
    instead: enqueueing them only ever produced a job the worker had to skip
    with `plaid_item_not_found_skip` (56 wasted round trips for one stranded
    prod Item between 2026-05-30 and 07-27). The ownership lookup FAILS OPEN —
    a DB_CORE error enqueues everything as before, because a transient read
    failure must never be read as "we don't own this Item" and swallow a real
    event for a live bank.
  - **`data_exports` is NOT in the reconciliation sweeper's scope — it
    self-heals in its own drain (2026-07-10).** `resetStaleExports()` at the
    top of `processNextExport` (the `*/5` export-drain cron → main worker's
    `/api/jobs/process-exports`) requeues rows stuck in `processing` >15 min
    (worker eviction / severed cron connection mid-job), dead-lettering ones
    that already exhausted `MAX_EXPORT_ATTEMPTS`. Keep it that way — a second
    resetter in `reconciliation.ts` would race it. Detail:
    [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
- **The Plaid webhook-silence alert is production-only.** `checkPlaidWebhookSilence`
  (in `lib/queue/reconciliation.ts`, run by the every-30-min reconcile cron) emails
  `ADMIN_ALERT_EMAIL` when no Plaid webhook has landed in `WEBHOOK_SILENCE_THRESHOLD_MIN`
  (180). It early-returns unless `PLAID_ENV === "production"`: the dev consumer runs
  the same cron with the same `ADMIN_ALERT_EMAIL` but `PLAID_ENV=sandbox` (no real
  webhook traffic), so without the gate it fired a duplicate, meaningless alert next
  to the prod one (2026-06-15).
- **Crons are bounded per invocation.** Batch caps (e.g. archive 100 groups/run,
  weekly-score `BATCH=200`) protect the worker CPU budget; backlogs drain over
  multiple ticks. Lifting a cap multiplies AI/email cost — make the per-user work
  lazy first (see [ai-features.md](ai-features.md)).
- **Two crons persist a resumable KV cursor across runs (2026-07-10 perf
  audit).** `cron:stale_items:cursor` (`stale-items.ts`, no TTL) lets the
  weekly stale-item sweep resume where the previous run stopped instead of
  re-scanning the same head of the keyset every week — capped at 200
  candidates/run, non-audit D1 writes for a page batched into one
  `DB_CORE.batch()` call, the hash-chained audit write per candidate kept
  strictly sequential (chain order matters). `audit:integrity_cursor`
  (`audit-integrity.ts`, 120d TTL) does the same for the daily audit-chain
  verification: the scan now RESUMES across days and cycles the whole 90-day
  window instead of restarting oldest-first every run, so the truncation
  alert (`windowComplete:false`) signals a per-cycle lag rather than a
  permanent never-verified gap. Detail: [security.md](security.md) §Audit
  logging.
- **External-API fetches inside a cron are `withTimeout`-bounded (2026-07-01,
  WORK-3/WORK-5).** A hung (not erroring) upstream can stall a whole cron
  invocation toward the Workers wall-clock kill, taking every sibling task in
  the same batch down with it — a plain fetch with no timeout is a latent
  cron-wide outage waiting on someone else's downtime. Bounded via the shared
  `withTimeout` helper (`lib/resilience.ts`): market-data calls in
  `lib/funds/fmp.ts` (Yahoo Finance + the FMP fallback, ~10s,
  `MARKET_DATA_TIMEOUT_MS`, serial over up to 120 symbols inside the 02:00
  batch), Browser-Rendering PDF calls in `lib/pdf/render.ts` (~30s,
  `PDF_RENDER_TIMEOUT_MS`, throws `PdfRenderError`/`RequestTimeoutError` on
  timeout — the monthly-report PDF step degrades to JSON+email per its
  documented best-effort contract), and the CF-API D1-size fetch in
  `daily.ts`'s `checkD1Sizes` (~10s, `CF_API_TIMEOUT_MS` — this one matters
  doubly because `checkD1Sizes` runs these SERIALLY, ahead of the rest of the
  daily `allSettled` batch, so an unbounded hang there blocked everything
  after it, not just its own sibling).
- **Cost/retention alerts fire at most once per `(metric, threshold, month)`** via
  the `cost_alert_history` dedup ledger (compound-audit). Resetting = deleting the
  row.
- **Cold archives + reports + exports write to the PRIVATE R2 bucket, never
  the public one (2026-07-01, LIFE-1).** The public `R2` binding (bucket
  `compound-files`) is served bucket-wide at the public custom domain
  (`assets.makeitcompound.com`), so it may only ever hold public-safe assets
  (avatars, coach avatars, brand logos) — financial artifacts under a
  UUID-deterministic key on that bucket are effectively unauthenticated once
  the UUID leaks (API payloads, coach views, partner views). Every
  cold-archive/report/export writer instead calls `requirePrivateR2(env)`
  (`lib/r2-private.ts`), which resolves the `R2_PRIVATE` binding (bucket
  `compound-private`, NOT served publicly) and **throws** if it's unbound —
  fail loud rather than silently falling back to the public bucket. This
  covers: the monthly-report JSON + PDF (`lib/reports/monthly.ts`,
  `src/workers/cron/monthly-report.ts`), the GDPR data-export JSON
  (`lib/lifecycle/data-export.ts`), and every cold archive `daily.ts` writes
  (audit-log, webhook_events, email_events, `coach_access_log`, cancelled-coach
  session notes, and the transactions archive). The `audit_log` archive
  specifically prefers a dedicated `R2_AUDIT` binding (bucket
  `compound-audit`, object-locked/indefinite-retention, prod-only) and falls
  back to `R2_PRIVATE` only when `R2_AUDIT` isn't bound
  (`env.R2_AUDIT ?? requirePrivateR2(env)`) — the other archive types do NOT
  get that fallback (they have finite retention windows an indefinite lock
  would wrongly make permanent). **Reads probe private-first with a legacy
  public-bucket fallback** until the one-time migration of pre-2026-07-01
  objects completes: `r2GetPrivate`/`r2HeadPrivate`/`r2ListPrivate`
  (`lib/r2-private.ts`) check `R2_PRIVATE` first and fall through to the
  public `R2` binding only on a miss, so reports/exports/archives written
  before the segregation stay reachable without a backfill job.
- **The transactions archive purges each row's Vectorize embedding in the same
  pass (2026-07-01).** `archiveOneUserMonth` deletes the archived ids from
  `VECTORIZE` (≤100-id chunks — Vectorize's hard per-call cap, error 40007;
  best-effort — a failure logs
  `archive_vector_purge_failed` and never stalls retention) BEFORE deleting the
  ledger rows: once the rows are gone, account deletion's live-row id scan can
  no longer reach those vectors. Deletion additionally sweeps ids out of the
  user's existing `archives/transactions/` objects for vectors that predate
  this purge (see [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md)).
  `archiveOneUserMonth` also MERGES with the existing R2 archive object before
  writing (read-modify-write: union the live D1 rows with the stored ones,
  deduped by id) rather than blind-overwriting the deterministic key — so a
  backdated txn into an already-archived month can't destroy prior rows (detail:
  [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md) §Archive
  job behavior).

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
    deliverability; transactional lifecycle notices are exempt (the ceiling is
    per-recipient volume, so BOTH providers bump it). The Resend plan
    limit + 95% kill switch are single-sourced in
    [lib/email/plan-limit.ts](../lib/email/plan-limit.ts) (shared with the
    cost-alert cron's 80% warning).
  - **Email provider split (2026-07-07).** The five deferrable digest types
    (`MARKETING_TYPES`: `monthly_report`, `win_of_week`, `mid_month_nudge`,
    `reengage`, `winback`) send via the **Cloudflare Email Sending binding**
    (`EMAIL_SEND` in wrangler.consumer.jsonc; wrapper
    [lib/email/cloudflare-send.ts](../lib/email/cloudflare-send.ts)) when it's
    bound — 3k/mo included on Workers Paid then $0.35/1k vs Resend's $0.90/1k
    overage. Invariants: **(1)** the binding has no server-side idempotency,
    so the queue keeps a provider-AGNOSTIC KV dedup marker
    (`email_sent:<same key as the Resend Idempotency-Key>`, 48h TTL, 2026-07-07)
    — checked before EITHER provider send and written after EITHER succeeds, so
    a Queue retry that lands on a different provider than the first attempt
    can't emit a second copy (Resend's own 24h Idempotency-Key can't dedup a
    cross-provider retry); the legacy `email_sent_cf:<same key>` marker is
    still READ for in-flight-retry back-compat. This also gives Resend-only
    lifecycle types a 48h KV dedup layered on top of Resend's 24h
    Idempotency-Key; **(2)** ANY Cloudflare send failure
    falls through to the unchanged Resend path (delivery never regresses on
    the beta product), EXCEPT `E_RECIPIENT_SUPPRESSED` (prior hard bounce /
    spam report) which drops the message rather than burning Resend
    reputation on a known-bad address; **(3)** Cloudflare-routed sends skip
    the Resend plan-limit gate AND `bumpEmailCounter` — `email_send_counters`
    tracks Resend plan usage only — but the gate re-applies on fallback;
    **(4)** everything else on the queue (billing lifecycle, bank warnings,
    coach/household notices, trial emails) stays on Resend; **(5)** metrics:
    Cloudflare successes write `email.sent` with `label2="cloudflare"`, plus
    `email.dedup_cf` / `email.cf_send_failed` / `email.cf_suppressed`. The
    admin-alert senders ([alert-email.ts](../src/workers/cron/alert-email.ts)
    `sendAdminAlert`, [audit-integrity.ts](../src/workers/cron/audit-integrity.ts))
    also prefer Cloudflare (sends to the VERIFIED admin destination address
    are free + quota-exempt on any plan) with the original Resend REST call
    as fallback — they no-op only when NEITHER provider is configured.
  - **Bounce/complaint suppression (2026-07-07).** The Resend webhook writes
    a KV suppression mark ([lib/email/bounce-suppression.ts](../lib/email/bounce-suppression.ts),
    key `email_bounce:<lowercased address>`) on PERMANENT bounces (90d TTL)
    and spam complaints (365d) — transient bounces never suppress.
    `sendQueuedEmail` checks it for MARKETING_TYPES only and skips
    (`email.bounce_suppressed` metric); transactional lifecycle mail on the
    queue is exempt (required + low-volume). Everything fails OPEN — a KV
    error never blocks a send. Both workers share the KV namespace, so the
    main-worker webhook's mark gates the consumer's sends.
  - **Cloudflare email health tripwires (cost-alerts cron).** The Cloudflare
    digest path bumps atomic D1 counters (`email_cf_sent:<YYYY-MM>`,
    `email_cf_failed:<YYYY-MM-DD>` — the `ops_counters` table, compound-core,
    migration 0134, via [lib/ops-counters.ts](../lib/ops-counters.ts);
    2026-07-10 — moved off the prior racy KV get-then-put, which capped
    sustained writes at ~1/sec/key and silently undercounted under
    queue-consumer concurrency); `checkCloudflareEmail` in
    [cost-alerts.ts](../src/workers/cron/cost-alerts.ts) reads D1 SUMMED with
    the legacy KV keys (accumulating counters, so a sum not a max — through
    2026-08, until every pre-cutover KV value has rolled off its TTL) and
    alerts at 80% of the included 3k/mo quota (informational — overage is
    $0.35/1k) and at ≥10 Cloudflare failures across today+yesterday (means
    the split is broken and everything is silently riding the Resend
    fallback). Standard once-per-month per (metric, threshold) dedup. The
    per-recipient `email_daily:<recipient>:<day>` cap stays on KV (per-user
    cardinality doesn't contend the way one shared global counter does).
  - **An unknown email type skips, it does not dead-letter (2026-07-01,
    WORK-7).** `renderEmail`'s type switch has a `default` branch that logs
    `email_no_body` and returns an empty `{subject:"", html:""}` instead of
    throwing. This matters for deploy skew: if the main worker (the producer)
    ships a new `EMAIL_QUEUE` message type before the consumer worker is
    redeployed with the matching `renderEmail` case, the OLD consumer would
    otherwise throw on the unrecognized type, and a queue throw retries into
    the DLQ — the correct behavior for a real failure, but wrong for a
    same-deploy race that resolves itself once the consumer catches up. The
    caller-side `email_no_body` check (empty subject/html → log + metric +
    return, no send, no DLQ) is what actually takes the message off the
    retry path.
- `src/workers/notification-hub.ts` — `NotificationHub` Durable Object (one per
  user). See [notifications-and-realtime.md](notifications-and-realtime.md).
- `src/workers/push-delivery.ts` — native push dispatch.
- `src/workers/fanout.ts` + `src/workers/cron/fanout-producer.ts` — fanout queue.
  - **Five more crons converted to fanout (2026-07-10 perf audit).**
    `net_worth_milestone` (weekly), `wrapped` (Dec 26–31), `plus_upsell`
    (weekly), `annual_switch` (monthly), and `coach_session_brief` (hourly —
    the `meeting-cadence.ts` pre-session-brief producer) each gained a
    producer that scans via `scanAndEnqueue` and a consumer handler in
    `src/workers/fanout.ts`. All five previously did inline per-user D1 work
    inside the cron invocation itself — a subrequest-ceiling risk past a few
    hundred candidates; producers are now O(pages scanned + one
    `sendFanoutBatch` per page). For `coach_session_brief`, `sendBriefEmail` +
    the `last_brief_sent_at` stamp now run in the fanout consumer
    (`sendCoachSessionBriefForCadence`) — the NOTIF-1 `suppressOutboundMessaging`
    guard and the KV send-idempotency marker moved with it, unchanged.
  - **Send windows (2026-07-09).** `scanAndEnqueue` accepts per-target
    `delaySeconds` and the three high-frequency push producers
    (daily-safe-to-spend, weekly-digest, wins) shift each user's message into
    a 09:00–20:59 window in `profiles.preferred_timezone` via
    `sendWindowDelaySeconds` (0 on missing/invalid tz — fail toward sending;
    capped at CF Queues' 12h max). `runDate`/`weekStart`/dedupe keys freeze at
    producer time, so a delayed message still writes the intended day's row.
    The net-worth-milestones + wrapped fanout producers (above) do NOT apply
    a send window (low volume — documented gap, not an oversight). The wins
    consumer also delivers a bell/push leg (`milestones_enabled`-gated)
    alongside the email — full contract in
    [engagement-and-progress.md](engagement-and-progress.md).
  - **Engagement-producer eligibility (2026-07-09; widened 2026-07-10).** Every
    engagement producer (daily-safe-to-spend, weekly-digest, wins, weekly-score,
    nudge, monthly-report, wrapped) selects users via the shared
    `ENGAGEMENT_ELIGIBLE_SQL` fragment + `adminEmailBind` from
    `fanout-producer.ts`, which mirrors the three `gateForApp` entitlement
    sources: an `EXISTS` on the user's own `subscriptions.status IN
    ('active','trialing')`, **OR household coverage** (any member of the user's
    `household_id` holds an active/trialing sub — a household shares one sub,
    so the covered partner is a full user), **OR an ACTIVE sponsored seat**
    (`sponsored_seats.status = 'active'`; deliberately NOT extended by
    gateForApp's 14-day access grace — a lapsing seat keeps app access but
    outbound sends stop immediately), **OR the two-signal platform admin**
    (`role='admin' AND lower(email) = ADMIN_EMAIL` — never role alone). Prior
    to 2026-07-10 only an own sub counted, so household-covered partners and
    sponsored clients were entitled to the app but silently excluded from every
    engagement cron (no weekly score rows, no digests). The admin arm is
    founder-bypass site **(5)** in the CLAUDE.md platform-admin contract: the
    2026-07-06 supersede-cancel of the founder's personal sub silently dropped
    them from every engagement cron until 2026-07-09. `ADMIN_EMAIL` must be set
    on the CONSUMER worker (`wrangler.consumer.jsonc`, both env blocks) — unset
    binds `""`, which matches no row (fails closed). MUST NOT be replaced with
    a per-producer inline `JOIN subscriptions` again; new engagement producers
    use the shared fragment. Real-SQL guard:
    `__tests__/src/workers/cron/engagement-eligibility.test.ts`.
- `src/workers/workflows/account-deletion.ts`,
  `src/workers/workflows/plaid-onboarding.ts` — Cloudflare Workflows (durable,
  multi-step). **Per-step rundown:** [docs/workflows.md](../docs/workflows.md).

### Crons (`src/workers/cron/`)
- `daily.ts` — `runDailyCron` at **02:00 UTC**: retention sweeps,
  `checkD1Sizes`, Plaid orphan detection,
  `notifyCoachesWithoutSubscription`, cost checks, plus two growth emails
  (2026-07-07): `remindExpiringHouseholdInvites` (WS-7 — pending invites
  entering their last 48h get ONE reminder; the token is ROTATED because the
  DB stores only its hash, so the reminder carries a fresh link that
  supersedes the original; `reminder_sent_at`, migration 0118, dedupes) and
  `sendOnboardingAbandonedNudges` (WS-5 — "finish your setup" email for
  budget setups incomplete 24–48h after creation; once per user ever via a
  `notification_log` marker; transactional, never via Cloudflare Email
  Sending). The four R2 cold archivers run separately 30 minutes later — see
  `runDailyArchiveCron` below. (Two passes in the same file, no separate
  retention worker.)
  - **Cold archivers split into their own 02:30 UTC pass (2026-07-10 perf
    audit).** `runDailyArchiveCron` — a NEW `"30 2 * * *"` trigger in
    `wrangler.consumer.jsonc` — runs `archiveOldTransactions` →
    `archiveOldAuditLogs` → `archiveCancelledCoachSessionNotes` →
    `archiveOldCoachAccessLog` SEQUENTIALLY (not `Promise.allSettled`) and
    STOPS for the night the moment one reports it exhausted its own cap (each
    returns a boolean); all four are age-based/idempotent/resumable, so a
    capped night simply resumes the next night. Bundled into the SAME 02:00
    invocation as the ~16 other tasks above, the four archivers alone could
    exceed the consumer worker's per-invocation subrequest ceiling — the
    30-minute-later slot gives them a dedicated budget. Per-archiver caps:
    `archiveOldTransactions` → `TRANSACTION_ARCHIVE_MAX_GROUPS = 100` (was
    200); `archiveOldAuditLogs` shares ONE 40-iteration budget across its
    three internal loops (audit_log, webhook_events, email_events);
    `archiveCancelledCoachSessionNotes` now has one GLOBAL 20-batch budget
    across every candidate coach in the run (was PER-COACH, which had no
    overall ceiling); `archiveOldCoachAccessLog` caps at ≤20 iterations.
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
  - **GDPR export purge joined the retention sweeps (2026-07-10, cost).**
    `purgeExpiredDataExports` ([lib/lifecycle/export-purge.ts](../lib/lifecycle/export-purge.ts))
    runs in the same `Promise.allSettled` batch as `cleanupLogs`: hard-deletes
    `data_exports` rows + their R2 objects past `EXPORT_RETENTION_DAYS` (30),
    object-before-row so a failed R2 delete retries next run. Bounded 100
    rows/run. Independent owner from `resetStaleExports` (stuck `processing`
    rows) — the two don't overlap. Detail:
    [specs/data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
  - **`LOG_RETENTION` gained two tables (2026-07-10 perf audit).**
    `active_sessions.last_active_at` (90d — the sweep migration 0008's comment
    promised but that was never built) and `ops_counters.updated_at` (60d —
    bounding the new D1 operational-counter rows `checkCloudflareEmail` and
    `checkAiUsage` below now read).
- `cost-alerts.ts` — `checkCostThresholds`, `checkHouseholdPlaidCost`
  (count-based >20/household early warning), `checkHouseholdMargin` (2026-06-24,
  **margin-based**; TIER-AWARE since 2026-07-10: estimates each household's
  Plaid $/mo from its product mix — base rate on every account, with the
  recurring + investments adders applied ONLY to Plus-tier households (both
  products are Plus-gated) — and alerts on households whose cost reaches their
  net subscription revenue, i.e. the ones actually LOSING money, not just the
  big ones. The household's tier resolves from the owner's subscription;
  unresolved falls back to BASE (lower net → flags earlier, conservative).
  Scanned households are `ORDER BY` aggregate account count DESC before the
  500-household `LIMIT` (2026-07-10 — highest-cost households first, so any
  truncation drops the cheapest ones, never an arbitrary DB-order slice).
  All rates + the tier-split net revenue (Base $8.99 / Plus $15.64) come from
  the shared cost model [lib/plaid/cost-model.ts](../lib/plaid/cost-model.ts)
  — the single source of truth also used by the /admin dashboard's
  `lib/admin/metrics.ts`; overridable via
  `PLAID_COST_PER_ACCOUNT`/`NET_REVENUE_PER_SUB_USD` (Base only — the Plus net
  is a code constant there)),
  `checkAiUsage` (2026-07-10 — Workers-AI tripwire, the one metered dependency
  that previously had none: reads `lib/ai/budget.ts`'s `ai:calls:<date>`
  counter — the D1 `ops_counters` row, maxed against the legacy KV value
  through the 2026-07→08 transition — and admin-alerts at 80% of
  `AI_DAILY_CALL_CAP`, standard monthly dedup),
  `detectPlaidProductRatchet` (2026-07-10, detect-only, never auto-revoke:
  Plaid bills subscription products at the ITEM level for as long as the Item
  exists, so a Plus→Base downgrade stops our recurring/investments calls but
  NOT Plaid's per-account charge on already-initialized Items — this sweep
  lists non-Plus users with leftover `account_holdings.source='plaid'` or
  `recurring_streams` rows (via `allLedgerShards`) for the admin to resolve
  with Plaid support or a relink; monthly dedup. **Residue guard 2026-08-01:**
  users whose `plaid_items` are ALL `disconnected` are skipped — disconnect
  runs `/item/remove` first, so nothing is billing and their leftover ledger
  rows are pre-disconnect residue, the 2026-07-31 false positive;
  `needs_reauth` still counts as live),
  `detectOrphanedPlaidItems` (files active Items whose owner's sub is
  cancelled/paused into `plaid_orphaned_items` — now RE-CHECKS `isEntitledToApp`
  (coach / household-owner / sponsored-seat coverage) before filing, 2026-07-08,
  so a still-entitled owner's live bank connection is never surfaced for
  revocation; the `cost.plaid_orphans` metric counts the post-entitlement-filter
  set, not the raw cancelled/paused candidate count; bounded at 300 candidates
  with the per-candidate `isEntitledToApp` re-check chunked 10-wide, 2026-07-10
  — bounds concurrent fan-out to DB_CORE instead of serializing hundreds of
  round trips),
  `detectZeroAccountItems` (subscription-agnostic daily sweep for active Plaid
  Items with zero accounts — re-link zombie husks billed for nothing, files them
  into `plaid_orphaned_items` status `'zero_accounts'`; closes the gap where the
  orphan detector only caught cancelled users — see
  [plaid-integration.md](plaid-integration.md)),
  `detectUnknownItemWebhooks` (2026-07-27 — the INVERSE of the two detectors
  above: Items live at PLAID with no `plaid_items` row here at all, stranded
  by a link that failed after the token exchange, so we hold no access_token
  and only Plaid support can remove them. Diffs 14 days of `webhook_events`
  item_ids against `plaid_items` (bounded at 500 distinct ids, `log.warn` on
  truncation) and alerts with the Item IDs to send to Plaid. Detect-only and
  deliberately NOT filed into `plaid_orphaned_items` — that table needs a
  `user_id` and feeds a revoke UI that can only call `/item/remove` with a
  stored token. This alert is the ONLY surface for the class now that the
  webhook-route + reconciliation fixes removed the log noise it used to
  produce — see [plaid-integration.md](plaid-integration.md)),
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
  here; a re-run that changes the score NULLs any persisted narrative). Money
  factors grade the month's pace (`scoreWindowFor`: month-to-date, or the
  previous full month on early-month Mondays), monthly figures prorated via
  `prorateMonthlyCents`; engagement stays weekly; each row persists its
  `ScoreExplanation` (incl. top-5 purchases) inside the `components` JSON
  (basis + explanation contract:
  [budgets-goals-debts.md](budgets-goals-debts.md) §Budget health score).
  Every input to `scoreOneUser` MUST be household-scoped — in particular
  the transfer/reward exclusion is `cashflowExclusionClauseForUsers(scope.userIds)`,
  never the scored user's own `getTransferCategoryIds` (2026-07-10: the per-user
  list made one member's transfers count as the other's spend, splitting a
  household's scores 47 vs 79; `weekly-digest.ts` had the identical pairing in
  its spend sums, fixed the same day — any cron summing household-scoped
  transactions must use the household-union exclusion, guarded by
  `__tests__/lib/health-score-read.test.ts`). After the row write it busts every member's
  Progress KV cache (`invalidateProgressCache`). Display reads go through
  [lib/health-score-read.ts](../lib/health-score-read.ts) — see
  [engagement-and-progress.md](engagement-and-progress.md) §One score per
  household.
- `wrapped.ts` — Compound Wrapped year-in-review delivery (WS-14): the 09:00
  dispatcher fires the producer daily **Dec 26–31**, fanned out per-user like
  the other converted crons above; once-ever `wrapped-<year>-<userId>` dedupe
  (userId included since 2026-07-10 — it was the one producer still hashing a
  year-only id, a global-PK collision that silently dropped a second user's
  notification) makes repeats free retries. Cheap activity gate only
  (distinct-months ledger count) — the full aggregation (lib/reports/annual.ts)
  runs when the user opens /app/wrapped. Full contract:
  [notifications-and-realtime.md](notifications-and-realtime.md) §Compound
  Wrapped.
- `nudge.ts` — mid-month nudge. The headline budget figure is **method-aware**
  (sourced from the resolved setup's `method_data`, not the legacy `budgets`
  table, which is Plan-Ahead-only): PYF → available-to-spend, envelope → funded
  total, zero-based → income assigned, 50/30/20 → spendable (needs+wants) share,
  plan-ahead → fixed+day-to-day+sinking. When no meaningful figure resolves
  (incomplete setup, income not declared, or custom — no single headline
  number), `nudgeOneUser` **skips the send entirely** (user stays eligible for
  next cycle) rather than email a contentless check-in. Reading `budgets` for
  every method showed PYF users "$X spent out of your $0 budget" (2026-06-24).
  **The AI subject call runs at RENDER time (2026-07-16 Workers-AI cost
  fix):** `nudgeOneUser` enqueues generateSubject's inputs (`firstName`,
  `status`, `aiOk` — the latter computed from `isRecentlyActive` +
  `isAiOptedOut`) instead of a pre-generated subject; the model call itself
  happens in queue-consumer.ts's `mid_month_nudge` render case, AFTER the
  dev-outbound suppression / Resend plan-limit stop / bounce suppression /
  per-recipient daily cap in `sendQueuedEmail` — mirroring the pre-existing
  `reengage` flow, whose producer (`stale-items.ts`) never calls `env.AI` at
  all. Before this fix the model call ran BEFORE those gates, so a recipient
  one of them dropped anyway still cost a discarded model call every week.
  A legacy in-flight message from before the deploy still carries a
  pre-generated `subject` — the render case detects it (`"subject" in msg`)
  and renders it unchanged, never regenerating.
- `monthly-report.ts` — monthly report email + PDF. Per-category "over/under
  budget" labels render ONLY when the category has a budget (`budgetedCents >
  0`) — method users have no legacy `budgets` rows, so unconditionally labeling
  showed every category "over budget" (2026-06-24); the method narrative comes
  from `methodReportSummary`. This email and the win-of-week email (`wins.ts`)
  append a best-effort referral-nudge block when the producing cron resolves
  the sender's share code (`getReferralCodeForEmail`, `lib/referrals.ts` —
  omitted for ineligible users or on any error, never blocking the send;
  behavioral contract in
  [subscriptions-and-billing.md](subscriptions-and-billing.md) §Referral
  program). Also
  renders a branded PDF (`renderMonthlyReportPdfHtml` → Browser Rendering REST via
  `lib/pdf/render.ts`) and stores it at `reports/{userId}/{month}.pdf` in the
  PRIVATE R2 bucket (`requirePrivateR2`, see the R2 segregation invariant
  above) for the web/email/mobile download. Best-effort: needs
  `CLOUDFLARE_API_TOKEN` (Browser Rendering: Edit) on the consumer worker; when
  unset the PDF is skipped and the JSON + email still deliver. PDF presence is
  tracked separately from the JSON so a retry can backfill it.
  - **Idempotency is two-keyed (2026-07-01, WORK-2).** The R2 JSON object at
    `reports/{userId}/{month}.json` (checked via `r2HeadPrivate`) dedups the
    BUILD — a retry that finds the object skips re-assembling the report. But
    the object write and the notification/email enqueue are two separate
    steps; a crash in that window (e.g. a consumer eviction) previously meant
    the retry hit the `existing → return` branch and the user's report email
    was **permanently** suppressed even though the report itself existed. The
    `existing` branch now ALSO checks `notification_log` for a
    `monthly_report` row with the EXACT subject for that month
    (`emailAlreadyLogged`) — if the email marker is missing, it loads the
    already-built report and re-runs the bell insert + `enqueueReportEmail`,
    recovering the missed enqueue/bell instead of silently dropping it. So:
    the R2 object is the BUILD dedup key, the `notification_log` row (exact
    type + subject) is the EMAIL dedup key, and the recovery path re-derives
    one from the other.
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
  `heartbeat.ts`, `alert-email.ts`, `renewal-reminder.ts`, `weekly-digest.ts`,
  `daily-safe-to-spend.ts`, `budget-method-events.ts`, `vectorize-backfill.ts`,
  `cost-alerts.ts` (detailed above), `weekly-score.ts` (detailed above),
  `winback.ts` / `coach-nurture.ts` / `coach-reengagement.ts` /
  `activation-drip.ts` /
  `coach-onboarding-drip.ts` / `coach-plan-recovery.ts` /
  `coach-seat-utilization.ts` / `plus-upsell.ts` / `annual-switch.ts` /
  `coach-directory-nudge.ts` / `dormant-accounts.ts` (detailed below).
  - **`meeting-cadence.ts`'s pre-session-brief sender is prod-guarded
    (2026-07-01, NOTIF-1).** `sendBriefEmail` POSTs directly to the Resend API
    (bypassing `trackedSend`/`sendQueuedEmail`) so it needs its own explicit
    `suppressOutboundMessaging(env.ENVIRONMENT)` check — without it, a
    deployed **dev** worker emailed real coaches a brief containing real
    client names and financial data, exactly what the guard exists to
    prevent. `CadenceCronEnv` now carries `ENVIRONMENT` for this purpose. A
    suppressed send returns `true` (not `false`) so `last_brief_sent_at`
    still stamps and the dev worker doesn't retry the same brief every tick.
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
  reconnect-warning email (KV-deduped, 14d grace, reuses `bank_disconnect_warning`
  with `reason: "dormant_reauth"` — the message's `reason` field selects the copy
  branch: the entitlement reaper's `entitlement_lapsed` renders resubscribe
  framing, stale/dormant keep the reconnect framing; 2026-07-22).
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
  household-covered, and deletion-scheduled users excluded.
  **The day-7 AI observation call runs at RENDER time (2026-07-16 Workers-AI
  cost fix):** the producer only flags `pendingObservation: true` on the
  enqueued message (still gated on `ai_opt_out` — an opted-out user's data
  never risks entering a prompt); `generateDay7Observation` itself runs in
  queue-consumer.ts's `winback` render case, AFTER the dev-outbound
  suppression / Resend plan-limit stop / bounce suppression / per-recipient
  daily cap in `sendQueuedEmail`. Before this fix the model call ran BEFORE
  those gates, so a day-7 recipient one of them dropped anyway still cost a
  discarded model call. Side effect: this also decouples the model call from
  the producer's `EMAIL_QUEUE.send` → `notification_log` INSERT ordering, so
  a `notification_log` write failure between those two statements can no
  longer trigger a second model call on a retried pass. A legacy in-flight
  message from before the deploy already carries the final `observation` (or
  omits it — thin data / opted out) and is rendered unchanged. The +1d/+7d
  stages also send a native-push complement via `dispatchPushIfTokens`
  (Gap 12 — no day-30 push; no-op unless `FCM_SERVICE_ACCOUNT_JSON` is set on
  the consumer worker). **The day-7 push no longer reuses the AI observation
  as its body (2026-07-16)** — the observation is now generated inside the
  email queue consumer, a different worker invocation than this push
  dispatch, so it isn't available here; the push always uses the generic
  fallback line instead of paying for a second model call just to
  personalize it. The same 09:00 UTC dispatcher also invokes
  `POST /api/jobs/recurring-invoices` (bearer-gated, `JOBS_TRIGGER_SECRET`)
  over the `MAIN_APP` service binding — the coach recurring-invoice generator
  runs on the MAIN worker (it uses `getEnvAsync` + the shared
  `lib/mutations/coach-payments` helpers), not the consumer. It takes a
  short-TTL KV advisory lock and resumes an orphan draft rather than
  re-cloning on a send failure — full behavior in
  [coach-payments.md](coach-payments.md) §Flows (Recurring generation). The
  daily 02:00 cron additionally archives cancelled coaches'
  `session_notes` to R2 at 90 days (`archiveCancelledCoachSessionNotes`).
- `coach-nurture.ts` — `runCoachNurtureCron`, daily in the 09:00 UTC
  dispatcher (2026-07-09): the 5-email coach-lead nurture drip
  (day 0/3/7/14/21 — copy in `outreach/templates/nurture-sequence.md`,
  bodies in `lib/email/templates/coach-nurture.ts`) for `/coaches/toolkit`
  leads. Reads `coach_nurture_enrollments` (compound-audit, migration 0125;
  enrolled by `POST /api/subscribe` when `signupSource="coach-toolkit"` via
  `lib/marketing/nurture.ts` — idempotent, re-signup never re-enrolls) and,
  for each lead whose NEXT step is due (`now >= enrolled_at + offset`, so a
  missed cron day stretches the sequence rather than skipping a step; max
  one email per lead per day), enqueues `type:"coach_nurture"` onto
  EMAIL_QUEUE. Batch-capped at 200/run (`coach_nurture_capped` log).
  Progression (`last_step_sent`/`last_sent_at`, step 5 → `completed_at`) is
  stamped by the producer after a successful enqueue, guarded on the step it
  read. Delivery flows through the standard `sendQueuedEmail` **Resend**
  path and inherits `suppressOutboundMessaging`, bounce suppression + the
  per-recipient daily cap (via `LEAD_MARKETING_TYPES` — the recipient is a
  LEAD with no profiles row; deliberately NOT in `MARKETING_TYPES`, so these
  never route via the Cloudflare Email Sending split), the Resend plan-limit
  gate, and the KV send-idempotency marker
  (`email_sent:coach_nurture:<email>:<step>`). Every email carries the row's
  stored 48-hex unsubscribe token (List-Unsubscribe headers + footer link →
  `/unsubscribe?channel=coach_nurture`, which stamps `unsubscribed_at` and
  best-effort opts the Resend contact out of the Newsletter topic). Email 5's
  booking link reads `NEXT_PUBLIC_CALENDLY_URL` (consumer wrangler var,
  mirrors the main worker's; falls back to `/coaches`); sends go out with the
  marketing from-address and `reply_to: ADMIN_ALERT_EMAIL` (the copy invites
  real replies). Behavior contract:
  [marketing-content-legal.md](marketing-content-legal.md) §Coach Onboarding
  Kit.
- `coach-reengagement.ts` — `runCoachReengagementCron`, daily in the 09:00
  UTC dispatcher (2026-07-11, marketing-plan Track A2): the 3-email
  re-engagement drip (day 3/10/21 after application — copy in
  `outreach/templates/reengagement-sequence.md`, bodies in
  `lib/email/templates/coach-reengagement.ts`) for coaches who applied at
  `/coaches/apply` but never picked a paid plan. Reads
  `coach_reengagement_enrollments` (compound-audit, migration 0135; enrolled
  best-effort by `submitCoachApplication` via `lib/marketing/reengagement.ts`
  — idempotent, re-application never re-enrolls) with the coach-nurture
  producer mechanics (due = `now >= enrolled_at + offset`, stretch-never-skip,
  one email/applicant/day, 200/run batch cap `coach_reengagement_capped`,
  advance guarded on the step read, step 3 → `completed_at`). Unlike nurture
  the recipients ARE users, so each due row is gated against compound-core at
  send time (D1 can't cross-DB join): an existing `coach_subscriptions` row
  (even cancelled — they DID pick a plan; churn is `winback` territory), a
  REJECTED application, a scheduled deletion, or a missing profile is a
  TERMINAL skip (stamps `completed_at`, never sends); a
  `product_updates_enabled = 0` opt-out stamps `unsubscribed_at`; a
  still-PENDING application DEFERS the step (no send, no advance — plan
  selection is post-approval, so "pick a plan" mail while review is the
  blocker would read wrong; the sequence stretches until approval). The
  due-row scan also honors a `coach_nurture`-channel unsubscribe on the same
  email (same DB — one coach-drip opt-out silences both). Delivery:
  `type:"coach_reengagement"` on EMAIL_QUEUE via `LEAD_MARKETING_TYPES`
  (Resend-only, marketing safeguards, KV marker
  `email_sent:coach_reengagement:<email>:<step>`); every email carries the
  row's stored 48-hex token (List-Unsubscribe headers + footer →
  `/unsubscribe?channel=coach_reengagement`, permanent, no Resend-topic
  mirror — applicants aren't broadcast-topic contacts). Email 3's booking
  link reads `NEXT_PUBLIC_CALENDLY_URL` (same fallback `/coaches`); sends go
  out from "David at Make It Compound" with `reply_to: ADMIN_ALERT_EMAIL`
  (email 1 is a pure "what's blocking you?" reply ask). NOTE the deliberate
  audience overlap with `coach-plan-recovery.ts` + the legacy day-7
  activation reminder for APPROVED no-sub coaches: those are
  approval-anchored one-shots, this is the application-anchored sequence;
  worst case a coach approved on day ~0 gets the plan-recovery email and
  step 1 in the same window (the per-recipient daily marketing cap bounds
  stacking). Funnel context: [coach-platform.md](coach-platform.md) §Coach
  lifecycle emails.
- `activation-drip.ts` — `runActivationDripCron`, daily in the 09:00 UTC
  dispatcher (2026-07-09): the day-1/3/7 consumer ACTIVATION drip (bodies in
  `lib/email/templates/activation-drip.ts`) for new signups who haven't
  activated — day 1 "connect your bank" (answers the trust hesitation:
  read-only via Plaid, encrypted, credentials never seen), day 3 the four
  budget methods in one methodology-neutral line each (never the trademarked
  phrase), day 7 a personal founder note ("What's in the way?" — zero
  features, `reply_to: ADMIN_ALERT_EMAIL`, from-name "David at Make It
  Compound"). Audience is computed at send time (winback pattern, no
  enrollment table): profiles with `role NOT IN ('coach','admin')`, not
  deletion-scheduled, `COALESCE(product_updates_enabled, 1) = 1` (same
  unsubscribe gate as winback), created in the step's half-open window
  `[offset, offset + 2)` days ago — the 2-day tolerance means a missed cron
  day stretches the sequence (coach-nurture property) instead of skipping
  the cohort, and the windows never overlap so one run sends at most one
  step per user. NOT-activated = missing either half of
  (`onboarding_completed_at` set AND ≥1 `plaid_items` row with
  `status != 'disconnected'`) — activating mid-sequence drops the user from
  the scan, so later steps suppress for free; household members whose OWNER
  has a connected Item are excluded (covered by the shared budget). Dedup
  mirrors winback: `notification_log` rows typed `reengagement`, subject
  `activation:<step>:…` (once per user per step, ever), written after the
  enqueue. Delivery: `type:"activation_nudge"` on EMAIL_QUEUE through the
  standard `sendQueuedEmail` **Resend** path via `USER_DRIP_TYPES` —
  marketing safeguards (bounce suppression, per-recipient daily cap) plus
  the profiles `product_updates` unsubscribe token/footer +
  List-Unsubscribe headers, but deliberately NOT in `MARKETING_TYPES`
  (never the Cloudflare Email Sending split — day 7 carries a personal
  reply-to; volume is one email per new signup per step). Inherits
  `suppressOutboundMessaging`, the Resend plan-limit gate, and the KV
  send-idempotency marker (`email_sent:activation_nudge:<email>:<step>`).
  Distinct from `sendOnboardingAbandonedNudges` (WS-5), which targets a
  STARTED-but-incomplete `budget_setup` row in a 24–48h window — the drip
  targets the earlier stall (signed up, never connected a bank), and the
  activation check keeps the two from chasing the same healthy user.
- `coach-onboarding-drip.ts` — `runCoachOnboardingDripCron`, daily in the
  09:00 UTC dispatcher (2026-07-09): the day-1/3/7 COACH onboarding drip
  (bodies in `lib/email/templates/coach-funnel.ts`), anchored on
  `coach_subscriptions.created_at` (the Paddle webhook writes the row the
  moment an approved coach picks a plan) and requiring the sub to still be
  `trialing`/`active` at send time. Day 1 "invite your first client"
  (deep link `/coach/invite`, names the plan's included sponsored seats from
  `COACH_PLAN_BY_KEY`) — SKIPPED when the coach has a pending/active
  `coach_connections` row or ANY sent `client_invitations` row (a
  per-candidate compound-sessions probe); day 3 "make it yours" (default
  method for everyone via `/coach/settings/methodology`; white-label
  branding paragraph rendered only for Pro) — SKIPPED when branding is set
  (`brand_logo_r2_key`/`brand_tagline`) or `coach_settings.updated_at >
  created_at` (the approval seed writes equal timestamps, so a bare seeded
  row never counts as configured); day 7 founder note offering a 15-minute
  walkthrough (reply-driven — from-name "David at Make It Compound",
  `reply_to: ADMIN_ALERT_EMAIL`, same treatment as activation day 7). Skips
  are stateless (no dedup row) and re-evaluated inside the window. STOP
  condition drops fully-launched coaches (≥1 ACTIVE client AND
  branding-or-method configured) from the whole scan. The platform-admin
  founder is excluded via the two-signal check (`NOT (role='admin' AND
  lower(email)=ADMIN_EMAIL)` — the inverse of `ENGAGEMENT_ELIGIBLE_SQL`,
  same `adminEmailBind`). Half-open tolerance windows `[offset, offset+2)`
  (activation-drip property — stretch, never skip, never overlap); dedup via
  `notification_log` typed `reengagement`, subject
  `coach_onboarding:<step>:…` (once per coach per step, ever), written after
  the enqueue. Delivery: `type:"coach_onboarding"` on EMAIL_QUEUE through
  the standard `sendQueuedEmail` **Resend** path via `USER_DRIP_TYPES`
  (marketing safeguards + the profiles `product_updates` unsubscribe footer;
  deliberately NOT in `MARKETING_TYPES`); KV send-idempotency marker
  `email_sent:coach_onboarding:<email>:<step>`. Per-coach best-effort — one
  failure never aborts the stage.
- `coach-plan-recovery.ts` — `runCoachPlanRecoveryCron`, daily in the 09:00
  UTC dispatcher (2026-07-09): ONE once-ever recovery email to coaches
  approved ≥3 days ago (`coach_profiles.application_status='approved'`,
  `approved_at`) with **no `coach_subscriptions` row at all** — approval
  deliberately provisions no sub (the coach picks a plan at
  `/coach/onboarding`; the Paddle webhook is the sole writer), so this gap
  is real. A cancelled/past_due row means they DID subscribe once (churn,
  not recovery) and is excluded by design. Copy ("your spot is ready")
  derives the Starter price + included-seat count from `COACH_PLANS` and
  links `/coach/onboarding`. Forms a 2-touch sequence with the PRE-EXISTING
  `notifyCoachesWithoutSubscription` day-7 `coach_activation_reminder`
  (daily.ts, KV `coach:activation_reminder:<coachId>`): this is the day-3
  first touch, and any coach that legacy KV marker already covers is skipped
  (one recovery conversation per coach across both crons — protects the
  historical backlog from a re-mail at deploy). Founder excluded via the
  same two-signal check; dedup once-ever via `notification_log`
  (`reengagement`, `coach_plan_recovery:…`); delivery
  `type:"coach_plan_recovery"` via `USER_DRIP_TYPES` (KV marker
  `email_sent:coach_plan_recovery:<email>:`). Per-coach best-effort.
- `coach-seat-utilization.ts` — `runCoachSeatUtilizationCron`, monthly (1st)
  in the 09:00 UTC dispatcher under the same `dayOfMonth === 1` gate as
  `runMonthlyReportCron` (2026-07-09): "you have N sponsored seats waiting"
  to LIVE coach subs (`active`, or `trialing` with an unexpired trial — the
  `coachSubLive` rule from lib/coach/sponsorship.ts) where
  `includedSponsoredSeats(plan)` (from `COACH_PLAN_BY_KEY` — single source
  of truth) minus the coach's ACTIVE `sponsored_seats` count is ≥ 3
  (`COACH_SEAT_UTILIZATION_MIN_UNUSED`). Only `status='active'` seat rows
  count as used; a coach at/over allotment (unused ≤ 0) can never clear the
  floor so is never emailed, and an unknown plan resolves to 0 included
  seats (never sends). CTA links `/coach/invite`. Founder excluded via the
  two-signal check; dedup once-per-calendar-month via `notification_log`
  (`reengagement`, `coach_seats:<YYYY-MM>:…`); delivery
  `type:"coach_seat_utilization"` via `USER_DRIP_TYPES` (KV marker
  `email_sent:coach_seat_utilization:<email>:<YYYY-MM>`). Per-coach
  best-effort. Coach-facing behavior contract:
  [coach-platform.md](coach-platform.md) §Coach lifecycle emails.
- `plus-upsell.ts` — `runPlusUpsellCron`, weekly (Tuesdays) in the 09:00 UTC
  dispatcher (2026-07-09): ONE once-ever Base→Plus upsell to BASE-tier
  granting subs (`status IN ('active','trialing') AND plan_tier='base'`;
  household members whose OWNER holds a granting Plus sub are excluded via
  NOT EXISTS — they inherit Plus) showing a Plus-demand signal already in
  D1: manual `account_holdings` rows (compound-ledger, `source IS NULL OR
  source != 'plaid'`, probed per-candidate via the `ledgerForUser` seam) or
  a manually-valued property account (`accounts.subtype='property' AND
  home_value_auto_sync = 0`). Strongest angle present wins (investments
  preferred over property); dedup matches `plus_upsell:%` regardless of
  angle — one email EVER per user, not per angle. Standard consumer-drip
  gates (role NOT IN coach/admin — also excludes the founder — deletion
  guard, `product_updates` unsubscribe). Copy names the user's actual
  manual situation; pricing derives from `pricing-constants` (never
  hard-coded); CTA `/app/settings/billing` (where `ChangeTierButton`
  upgrades). Delivery `type:"plus_upsell"` via `USER_DRIP_TYPES` (KV marker
  `email_sent:plus_upsell:<email>:`); body in
  `lib/email/templates/plus-upsell.ts`. Per-user best-effort. Consumer-facing
  contract: [subscriptions-and-billing.md](subscriptions-and-billing.md)
  §Plan tiers.
- `annual-switch.ts` — `runAnnualSwitchCron`, monthly (2nd — deliberately
  off the day-1 monthly-report burst so the per-recipient
  MARKETING_DAILY_CAP never stacks) in the 09:00 UTC dispatcher
  (2026-07-09): ONE once-ever monthly→annual switch nudge to consumers on
  the MONTHLY cycle (`subscriptions.plan='monthly'`, `status='active'` —
  not trialing), tenure ≥90 days (`ANNUAL_SWITCH_MIN_TENURE_DAYS`, row
  `created_at`), and NO pending cancellation (`cancel_at_period_end = 0`).
  Standard consumer-drip gates as above. The message carries the row's
  `plan_tier` so the template derives the RIGHT tier's savings
  (12 × monthly − annual) from `pricing-constants`; CTA
  `/app/settings/billing` (`ChangePlanButton` — the email complement of the
  in-app `AnnualUpsellBanner`). Dedup once-ever via `notification_log`
  (`reengagement`, `annual_switch:…`); delivery `type:"annual_switch"` via
  `USER_DRIP_TYPES` (KV marker `email_sent:annual_switch:<email>:`); body
  in `lib/email/templates/annual-switch.ts`. Per-user best-effort.
- `coach-directory-nudge.ts` — `runCoachDirectoryNudgeCron`, monthly (3rd)
  in the 09:00 UTC dispatcher (2026-07-09): supportive, zero-shame
  coach-directory email to users over budget in ≥3 CONSECUTIVE completed
  months. **Math contract:** it never recomputes spend — it counts the
  deterministic `budget-over-<categoryId|pyf>-<YYYY-MM>` /
  `type='budget_threshold_over'` rows in compound-notifs that
  `checkBudgetThresholds` (lib/budget/threshold-alerts.ts — the budget
  page's exact envelope math + `budgetSpendExclusionClause`) already wrote,
  requiring one in EVERY of the last 3 completed months (the same
  precomputed signal the in-app contextual nudge `maybeCoachNudge` uses).
  Known under-selection, accepted: alerts require
  `inapp_budget_alerts_enabled`, and notifications retention (180d unread /
  30d dismissed) can erase a dismissed alert from the oldest month — both
  err toward missing a user, never wrongly emailing one. Gates: NO
  `coach_connections` row in any status except `removed`; role NOT IN
  coach/admin (founder excluded); granting own sub; deletion +
  `product_updates` guards; **at most once per 6 months**
  (`COACH_DIRECTORY_NUDGE_RESEND_DAYS` window on the `notification_log`
  `coach_directory_nudge:%` rows — windowed, not once-ever); batch cap
  `COACH_DIRECTORY_NUDGE_BATCH_CAP` (200) with a
  `coach_directory_nudge_cap_reached` log line (remainder re-qualifies next
  month). The email NEVER names categories or amounts (the render input
  can't carry them); CTA `/app/find-a-coach` + secondary public `/coaches`
  link. Delivery `type:"coach_directory_nudge"` via `USER_DRIP_TYPES` (KV
  marker `email_sent:coach_directory_nudge:<email>:<YYYY-MM>`); body in
  `lib/email/templates/coach-directory-nudge.ts`. Per-user best-effort.
- **Hourly hard-delete drain also recovers stalled deletions (2026-07-01,
  audit LIFE-2).** The hourly dispatch → `POST /api/jobs/hard-delete` →
  `findDueDeletions` now merges two sources: profiles rows whose grace
  elapsed, AND `deletion-pending:<userId>` KV tombstones stale >1 h (an
  account-deletion workflow that died after `delete-d1` — the profiles row is
  already gone, so the tombstone is the only signal left). Stale tombstones
  re-dispatch the idempotent workflow and raise a `deletion_tombstones_stale`
  Sentry alert; fresh ones are skipped as healthy in-flight runs. Detail:
  [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).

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
- **ISR revalidation queue (OpenNext, 2026-07-09).** Pages with a segment
  `revalidate = N` (the ISR marketing surfaces — homepage hero, `/coaches/apply`,
  `/coaches`, `/blog`, `/newsletter`, `/dpa`, `/security`) serve the stale copy
  and enqueue a **background** re-render via OpenNext's queue. That queue MUST be
  configured in [open-next.config.ts](../open-next.config.ts) — it is
  `queue: doQueue`, which sends to the `NEXT_CACHE_DO_QUEUE` Durable Object
  (class `DOQueueHandler`, exported by the OpenNext build; declared as a
  `durable_objects` binding + `new_sqlite_classes` migration in `wrangler.jsonc`,
  both the prod block AND `env.dev`). The DO re-renders by fetching the worker
  back through the `WORKER_SELF_REFERENCE` self service binding. **Do not remove
  any of the three** (config `queue`, the DO binding+migration, the self
  service binding): with `queue` unset it defaults to the `"dummy"` queue whose
  `send()` throws `FatalError("Dummy queue is not implemented")` on every stale
  page — caught + logged as `Failed to revalidate stale page …`, non-fatal to the
  request but ISR silently STOPS: stale pages freeze at their last-rendered
  (deploy-time) state and runtime env flips (e.g. `SIGNUPS_ENABLED`'s "coming
  soon" UI) never re-evaluate within their documented ≤1h window. The `env.dev`
  worker is a separate script with its own DO namespace, so the binding +
  migration are declared per-env, not inherited.

## Edge cases & rationale

- **"item not found" dead-letters** are skipped, not retried — orphaned Items from
  a failed initial link. See [plaid-integration.md](plaid-integration.md).
- **Client-side Sentry is live but LAZY (2026-07-15)** — the browser SDK
  (~170 KB gzip, previously the largest chunk on every marketing page) loads
  only via the dynamic-import loader `lib/sentry-client.ts`, the sole
  browser-side `Sentry.init` site (browser bundle is separate from the worker
  bundle, so no OpenNext esbuild conflict). Product surfaces
  (`/app|/coach|/admin|/auth`) load + init at boot, with Session Replay;
  marketing pages fetch nothing until the first non-`ignoreErrors` window
  error / unhandled rejection (buffered, captured post-init) or a router
  transition into a product surface. Handled errors (`lib/log-client.ts`)
  route through the same loader so `captureException` never runs against an
  un-init'd SDK. A new eager `import * from "@sentry/nextjs"` in client code
  is a review defect. Empty `NEXT_PUBLIC_SENTRY_DSN` short-circuits
  everything; `app/global-error.tsx` + per-segment `error.tsx` digests remain
  a fallback surface. Pinned by `__tests__/lib/sentry-client-lazy.test.ts`.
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
