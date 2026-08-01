# Notifications & Realtime

## Purpose

Three notification channels (in-app, email, native push) plus a WebSocket
invalidation layer that keeps the portal UI fresh without page reloads. Per-user
isolation is enforced at the routing layer by a Durable Object keyed on user id.

## Invariants

- **One NotificationHub Durable Object per user.** The consumer worker owns a
  `NotificationHub` DO keyed by `idFromName(userId)` — user isolation is enforced
  at the routing layer, so no cross-user leakage is possible.
- **Server mutations push invalidation after commit.** Server-side changes that
  happen without user action (Plaid sync, billing status flip, coach access events)
  call `lib/realtime.pushInvalidate(userId, tables)` AFTER commit, which posts
  `mic:invalidate` to the user's DO, fanned out to every open socket.
- **Pages opt into realtime explicitly via `<RealtimeMount tables={[...]} />`** and
  list ONLY the tables they read. The mount debounces a burst into a single
  `router.refresh()` (default 500ms) so a 200-row sync doesn't trigger 200
  re-renders.
- **`notify()` is the single in-app entry point** and unconditionally appends a
  fire-and-forget push dispatch after the in-app row insert + WebSocket fanout.
  It no-ops for users with no `device_tokens` — safe to call for web-only users.
  There is NO feature flag gating push (the old flag system was removed).
  Two dedup modes (`NotifyInput.dedupeId`): **deterministic-id** (set) is
  once-ever, keyed by `(user_id, id)`, survives read/dismiss —
  `INSERT OR IGNORE`; **unread-duplicate** (unset, a fresh UUID) skips only
  when an unread+undismissed row of the same `type` already exists.
  **Deterministic-id mode gates the WebSocket fanout AND the FCM dispatch on
  the insert's `meta.changes` (2026-07-01, NOTIF-4).** The
  SELECT-then-`INSERT OR IGNORE` pair races: two concurrent `notify()` calls
  with the same `dedupeId` can both miss the pre-check, but only one insert
  actually writes a row. Both dispatches (`waitUntil`-wrapped WebSocket push +
  native push) now run ONLY when `inserted.meta?.changes !== 0` — the losing
  call returns the id without double-dispatching. Unread-duplicate mode is
  deliberately untouched: its id is always a fresh UUID, so its insert always
  writes and both dispatches always run as before.
- **Consumer-worker callers MUST pass `env` into `notify()` (and
  `notificationExists`).** `notify(input, env?)` resolves the Worker env from
  the OpenNext request context (`getEnvAsync`) only when `env` is omitted —
  which works on the main worker but THROWS in the consumer worker (queue
  consumers/crons have no OpenNext context). Code reachable from the consumer
  (Plaid `incrementalSync` → `checkBudgetThresholds`, `markNeedsReauth`,
  `syncRecurringStreams`'s `recurring_detected`, `detectAndNotifySpendingAnomalies`)
  already holds a binding-sourced `env` and threads it through. Omitting it
  there silently drops the notification via `notify()`'s own catch
  (`notify_threw` — the 2026-06-16 budget-threshold incident).
- **Consumer pushes go over the `CONSUMER` service binding, not the public
  domain.** Both consumer-bound POSTs from the main worker — `lib/realtime.pushInvalidate`
  AND `notify()`'s WebSocket fanout (`pushToConsumer` in `lib/notifications.ts`) —
  MUST prefer the `CONSUMER` service binding (in-process RPC) and only fall back to
  a public `fetch` on `CONSUMER_WORKER_URL` when the binding is absent. The public
  `consumer.makeitcompound.com` domain sits behind the Cloudflare edge, which
  answers programmatic server-to-server POSTs with **403** *before* they reach the
  worker (the worker itself returns **404** for a bad secret, never 403). Calling
  the public URL directly was the cause of the "push returned 403" Sentry errors.
  `/__sentry-forward` (`lib/log.ts`) is binding-only for the same reason.
  **When `notify()` itself runs ON the consumer worker** (cron winback/monthly-report,
  Plaid-sync budget/anomaly alerts), there is no `CONSUMER` self-binding and no
  `CONSUMER_WORKER_URL`, so `pushToConsumer` instead calls the `NOTIFICATION_HUB`
  Durable Object **directly in-process** (its presence in `env` is bound only on
  the consumer). Before 2026-06-23 this path had no route and silently dropped the
  live fan-out with a `consumer_config_missing` warn — the in-app row persisted but
  no open WebSocket was notified.
- **Out-of-band sends MUST use `waitUntil`, never a bare `void`.** On Workers a
  bare `void promise` (or a fire-and-forget `void (async () => …)()` IIFE) is
  killed at response teardown, silently dropping the work. Both the WebSocket
  fanout AND the native-push dispatch inside `notify()` are wrapped in
  `waitUntil`; any caller that triggers `notify()` and returns immediately
  afterward (e.g. webhook handlers like `/api/webhooks/resend`) must `await` it
  or wrap it in `waitUntil` so the DB insert + push actually run.
- **Realtime scope is intentionally narrow.** Valid `InvalidateTable` keys
  (`lib/realtime.ts`):
  `transactions`, `accounts`, `plaid_items`, `subscriptions`,
  `coach_access_log`, `categories`, `budgets`, `goals`, `debts`,
  `notifications`, plus the logical `coach_messages` invalidation key
  (coach↔client chat — invalidate+refetch, NOT a streamed message body).
  Explicitly NOT enabled: `audit_log`, `webhook_events`
  (high-volume write paths the user never needs live).
- **Coach↔client chat uses invalidate+refetch, not socket streaming.** A sent
  message calls `notify()` (in-app row + push to the recipient) AND
  `pushInvalidate(recipientId, ["coach_messages"])`. The open thread mounts
  `<RealtimeMount tables={["coach_messages"]}>` (web) / invalidates
  `qk.coachMessages` (mobile) and refetches. The NotificationHub DO is NOT
  extended with a message-body broadcast type — the body travels only the
  normal load path. Both side effects live in the shared mutation
  `lib/mutations/coach-messages.dbSendCoachMessage`, so the web Server Actions
  and the REST mirrors can't diverge. (Detail: [coach-platform.md](coach-platform.md).)
- **Transaction subscriptions are user-scoped on the wire.** The `transactions`
  RealtimeMount passes `filter: user_id=eq.<id>` so only the caller's rows are
  broadcast.
- **Dead push tokens are pruned.** The dispatcher deletes `device_tokens` rows on
  `UNREGISTERED` / `INVALID_ARGUMENT` so the next notification doesn't retry them.
- **Push failures are logged, never silent.** `dispatchPushIfTokens` MUST NOT throw
  (it would fail the surrounding notification write), but it MUST log why a send
  produced nothing: `fcm_credential_failed` (unparseable service-account JSON or
  token-exchange failure — kills push for every device at once; common cause is a
  newline-mangled private key from `wrangler secret put`, so store
  `FCM_SERVICE_ACCOUNT_JSON` base64-encoded), `fcm_send_rejected` (per-token FCM
  rejection that isn't a dead token — `SENDER_ID_MISMATCH`, `THIRD_PARTY_AUTH_ERROR` /
  "Auth error from APNS" when the iOS APNs key isn't uploaded to Firebase, quota),
  and `fcm_send_network_error`. A silent `{ sent: 0 }` was previously the only
  signal and made push outages undiagnosable (the 2026-06-22 "in-app works,
  nothing on device" report).
- **Push is coalesced by type.** `collapseKey = notification type` so an
  hour-offline phone doesn't buzz five times on reconnect.
- **Budget-threshold alerts fire from Plaid sync, once per (tier, category,
  month).** After an `incrementalSync` lands new/changed spend, the consumer
  re-evaluates the live-month budgets and `notify()`s any category that crossed
  the user's configured warning % (`budget_threshold_warning`) or 100%
  (`budget_threshold_over`). Both types share the `inapp_budget_alerts_enabled`
  master toggle; the warning % (`budget_alert_threshold_pct`, 50–100, 100 = over
  only) lives in prefs and is read by the detector, NOT the gate. Idempotency is
  the deterministic `dedupeId` `budget-<tier>-<categoryId>-<YYYY-MM>`. The
  envelope + spend math MUST match the budget page (`amount_cents +
  rollover_cents`, transfer-excluded, refunds netted, floored at 0) so the alert
  never disagrees with the row. `initialSync` (24-month backfill) is skipped to
  avoid a connect-time storm, mirroring `recurring_detected` baseline
  suppression. The `over` alert's `actionUrl` deep-links to
  `/app/budget?cover=<categoryId>`, which auto-opens the cover modal.
  (Detail: [budgets-goals-debts.md](budgets-goals-debts.md); engine
  `lib/budget/threshold-alerts.ts`.)
- **`coach_invoice` and `subscription_superseded` are always-on billing
  notification types (2026-07-01).** Both are explicit `null`-gate cases in
  `gateForNotificationType` (`lib/notification-prefs.ts`) — a user can't opt
  out of being told an invoice arrived or that a redundant subscription was
  auto-cancelled, same as `subscription_payment_failed`/`subscription_trial_ending`.
  - **`coach_invoice`** — fires on invoice send/resend
    (`dbSendCoachInvoice`, `lib/mutations/coach-payments.ts`), in-app + native
    push + a `sendCoachInvoiceEmail` email. Deduped ONCE-EVER per invoice
    (`dedupeId: coach_invoice:<invoiceId>`) so a new cycle's recurring
    invoice still notifies while a prior cycle's is unread, and a manual
    resend never double-posts the bell/push (it re-fires only the email).
    `actionUrl` is always the internal `/app/settings/billing` — never the
    coach's external pay link. Android channel: `coach-activity`. Full
    behavior: [coach-payments.md](coach-payments.md).
  - **`subscription_superseded`** — fires from
    `supersedeConsumerSubForCoach` (`app/api/webhooks/paddle/route.ts`) when a
    coach's coach-plan subscription becomes paid `active` and their redundant
    personal consumer sub is refunded + cancelled. In-app + native push +
    a queued `EMAIL_QUEUE` message carrying `cancelSucceeded: boolean` so
    `src/workers/queue-consumer.ts` renders the matching template variant
    (the cancel is guarded separately from the refund — a cancel failure
    still notifies, with truthful "couldn't cancel" copy, under a DISTINCT
    dedupeId `sub-supersede-cancel-failed-<ref>` vs the success dedupeId
    `sub-superseded-<ref>`, so a later successful re-run still notifies
    rather than being swallowed by the earlier failure notice). Android
    channel: `account` (falls to the billing/lifecycle default — not
    `coach-activity`, since this is a personal-sub billing event, not a
    coach-relationship event). Full behavior:
    [subscriptions-and-billing.md](subscriptions-and-billing.md).

## Data model

- Notifications (compound-notifs DB; split out by migration 0020) — per-user
  in-app rows; spending anomaly (0052), monthly report (0055), recurring detected
  (0064), budget threshold warning/over (0077) types.
- Notification prefs — channels (0054), in-app monthly report (0056), budget
  alerts toggle + threshold % (0076).
- `device_tokens` (0018) — FCM/APNs tokens for native push.
- `push_subscriptions` (0058) — Web Push (VAPID) subscriptions.
- `email_events` (compound-audit) — delivery tracking; bounces/complaints kept 1yr,
  others 90d (see [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md)).
- `email_send_counters` — Resend send counters (webhook is source of truth when
  `RESEND_WEBHOOK_SECRET` set).

## Flows

### In-app + realtime
1. Mutation commits → `notify()` inserts the in-app row → WebSocket fanout via the
   user's DO → fire-and-forget push dispatch.
2. Open pages with a matching `<RealtimeMount>` receive `mic:invalidate`, debounce,
   and `router.refresh()`.

### Email (Resend + Cloudflare Email Sending — provider split 2026-07-07)
- Transactional (Resend): magic link, welcome, bank connected, bank re-auth
  required, unusual activity, account deletion confirmation, data export ready,
  billing (renewed / payment failed / trial ending), coach approved/activation.
  All have plain-text fallbacks.
- **Shell tagline is audience-selected (2026-07-09).** The two hand-synced
  branded shells (`emailChrome` in [lib/email.ts](../lib/email.ts); the queue
  `wrap()` in `src/workers/queue-consumer.ts`) render the brand tagline from
  `lib/copy.ts` by RECIPIENT: coach-recipient sends pass `audience:"coach"` →
  *"Coach the habit. Compound the results."* (`copy.taglineCoach`); everything
  else defaults to the customer tagline. Coach-recipient set: coach application
  received/approved/rejected, activation reminder, client method-changed +
  setup-completed (both TO the coach), the coach side of connect/disconnect,
  and queue types `client_cancelled`, `client_reactivated`,
  `subscription_superseded`, `coach_nurture`, `coach_reengagement`,
  `coach_onboarding`, `coach_plan_recovery`, `coach_seat_utilization`.
  Client-recipient mail ABOUT
  a coach (client invite, nudges, invoice notice,
  `coach_cancelled_client_notice`, `coach_directory_nudge`) MUST stay on the
  customer tagline, and the shells default to `"consumer"` so a new email can
  never accidentally show coach copy to customers. Pinned by
  `__tests__/lib/email-conventions.test.ts`.
- **Cloudflare Email Sending** (`EMAIL_SEND` binding, both workers; wrapper
  [lib/email/cloudflare-send.ts](../lib/email/cloudflare-send.ts)) carries two
  categories, ALWAYS with a Resend fallback on failure: **(1)** the consumer
  queue's five deferrable digest types (detail + invariants:
  [background-jobs-and-workers.md](background-jobs-and-workers.md) §Email
  provider split), **(2)** admin-only alert mail (anomaly/security alerts via
  `trackedSend({via:"cloudflare"})`, `sendAdminCoachApplicationEmail`, the
  consumer's `sendAdminAlert` + audit-integrity alert) — sends to the verified
  admin destination address are free + quota-exempt. `via:"cloudflare"` is
  reserved for ADMIN-ONLY mail; do not widen it to user-facing transactional
  sends without revisiting the split. Supabase auth mail and the marketing
  audience (Resend Contacts/Topics/broadcasts) are Resend-only by design.
- **Lifecycle drip sequences are gated on `product_updates_enabled`.** The
  consumer-queue drip sequences to users — winback (day 1/7/30 post-cancel)
  and the new-signup activation drip (day 1/3/7, `type:"activation_nudge"`,
  2026-07-09) — are producer-gated on
  `COALESCE(notification_preferences.product_updates_enabled, 1) = 1` and
  carry the profiles unsubscribe token (List-Unsubscribe headers + footer →
  `/unsubscribe?channel=product_updates`). Winback rides the digest split
  (`MARKETING_TYPES`); the activation drip is deliberately Resend-only
  (`USER_DRIP_TYPES`, never Cloudflare Email Sending) — its day-7 founder
  note sends from "David at Make It Compound" with
  `reply_to: ADMIN_ALERT_EMAIL`. Selection/dedup contract:
  [background-jobs-and-workers.md](background-jobs-and-workers.md) §Crons.
- **Mid-month nudge cadence is frequency-aware (2026-07-10).** The producer
  (`runNudgeCron`, [src/workers/cron/nudge.ts](../src/workers/cron/nudge.ts))
  fans out to every eligible user weekly regardless of their
  `notification_preferences.nudge_frequency` choice (`weekly|biweekly|off`,
  default `weekly`) — it only excludes `off`. The per-user dedup gate
  (`shouldSend`) is what actually enforces the chosen cadence: at least 6
  days since the last `mid_month_nudge` send for `weekly`, at least 13 days
  for `biweekly` (COALESCEd to `weekly` when the preference row/column is
  missing). Previously this threshold was a hardcoded 6 days regardless of
  preference, so `biweekly` subscribers silently got weekly volume. The AI
  subject-line call (`generateSubject`) is wrapped in `withAiBudget`
  ([lib/ai/budget.ts](../lib/ai/budget.ts)) — an exhausted global daily AI
  budget falls back to the deterministic templated subject, the same
  fallback used on an outright model failure.
- Main worker sends inline; consumer worker sends from the email queue. `RESEND_*`
  secrets on BOTH workers.
- `/api/webhooks/resend` (Svix-signed) becomes source of truth for
  `email_send_counters` when configured; inline `trackEmailSend()` defers to it.
  Cloudflare sends never hit that webhook and intentionally do NOT bump the
  counter — it tracks Resend plan usage for the plan-limit gate; Cloudflare
  volume is visible via the `email.sent` metric (`label2="cloudflare"`) and
  the `email_cf_sent:<YYYY-MM>` KV counter the cost-alert cron reads. The
  webhook's hosted-unsubscribe reconciliation (`contact.updated`/`created`)
  resolves the app user by an INDEXED `WHERE LOWER(email) = ?` lookup
  (`resolveUserIdByEmail`, backed by the expression index
  `idx_profiles_email_lower`, migration 0123) — a seek, not the pre-0123
  full-table scan / 1000-user admin-list ceiling.
- **Bounces/complaints suppress digest mail (2026-07-07).** The webhook writes
  a KV mark ([lib/email/bounce-suppression.ts](../lib/email/bounce-suppression.ts))
  on permanent bounces (90d) and complaints (365d); the consumer skips
  MARKETING_TYPES to marked addresses on BOTH providers. Transient bounces
  and transactional mail are unaffected; all reads/writes fail open. Detail:
  [background-jobs-and-workers.md](background-jobs-and-workers.md).
  **Same permanent-bounce/complaint condition also removes the Resend
  marketing Contact (2026-07-10):** the webhook best-effort calls
  `removeMarketingContact` ([lib/marketing/audience.ts](../lib/marketing/audience.ts)
  — the same helper account deletion uses) so a dead/complained address
  doesn't keep billing as a Contact forever. Transient bounces do NOT trigger
  removal (only the KV suppression mark). Fire-and-forget: awaited with a
  swallowed error so a removal failure can never fail the webhook ack.
- **Outbound suppressed off-prod.** Both send paths (`trackedSend` on the main
  worker, the consumer's `sendQueuedEmail` Resend call) short-circuit when
  `suppressOutboundMessaging()` ([lib/prod-guard.ts](../lib/prod-guard.ts)) is
  true — i.e. any deployed worker whose `ENVIRONMENT` is set and ≠ `production`
  (the dev worker). Only prod reaches real inboxes. Jest/local (ENVIRONMENT
  unset) and prod are unaffected. Escape hatch: `ALLOW_DEV_OUTBOUND=true` on the
  dev worker. This does NOT touch Supabase magic-link/OTP auth mail (sent by
  Supabase, not `trackedSend`), so dev sign-in still works. Native push has the
  same gate in `dispatchPushIfTokens`, and Web Push has it in `fanoutWebPush`
  (lib/push/fanout.ts, `environment` param) + the consumer's `maybeWebPush`
  early-out (guarded 2026-07-01 — the push twin of the NOTIF-1 email bypass;
  the prod-guard conventions test pins every `sendWebPush`/`fanoutWebPush`
  caller). The suppressed-send log line keys the
  address as `recipient` (`lib/email.ts`, `email_suppressed_non_prod`) — NOT
  `to` — specifically so `lib/log.ts`'s `SENSITIVE_KEY` redactor (which matches
  `email`/`recipient` but not `to`) catches and scrubs it.
- **Every direct-fetch Resend sender MUST carry its own guard — the two
  bypasses found 2026-07-01 (NOTIF-1/2) are the reason this is called out
  explicitly.** `trackedSend`/`sendQueuedEmail` are guarded internally, but a
  caller that posts to `api.resend.com` directly (bypassing both helpers) gets
  no suppression for free. `src/workers/cron/meeting-cadence.ts`'s
  `sendBriefEmail` (the pre-session-brief) now explicitly checks
  `suppressOutboundMessaging(env.ENVIRONMENT)` before its direct fetch — see
  [background-jobs-and-workers.md](background-jobs-and-workers.md). The
  documented, deliberate exemptions from this rule are the two ADMIN-ONLY
  alert senders — `src/workers/cron/alert-email.ts` and
  `src/workers/cron/audit-integrity.ts` — which intentionally email
  `ADMIN_ALERT_EMAIL` (an internal operator, not a user) from every
  environment, since an admin needs to see a dev-worker heartbeat/tamper alert
  too. **Narrowed 2026-08-01: COST alerts no longer ride the exemption** —
  `cost-alerts.ts`'s `sendAlertEmail` checks
  `suppressOutboundMessaging(env.ENVIRONMENT)` before calling
  `sendAdminAlert`, because dev cost numbers are sandbox noise, not spend
  (the recurring 14-row dev Enrich-failure mail). Alert history + metrics
  still record on a suppressed run; `ALLOW_DEV_OUTBOUND=true` re-enables for
  end-to-end tests, and every other `sendAdminAlert` caller (heartbeat,
  daily, audit-integrity) keeps the exemption.
  `sendBriefEmail` also (2026-07-10) checks a KV idempotency marker
  (`email_sent:meeting_cadence_brief:<cadenceId>:<next_session_at>`, ~48h TTL,
  mirroring the queue consumer's `email_sent:<idem>` convention) before its
  direct fetch and writes it after a successful send — a crash between the
  send and the D1 `last_brief_sent_at` UPDATE would otherwise re-email the
  coach on the next hourly tick. Best-effort; the D1 marker remains
  authoritative either way.

### Native push (FCM HTTP v1)
- Register at `/api/devices/register` (`{ platform, token, appVersion? }`),
  unregister at `/api/devices/unregister` (idempotent, by token).
- **Token ownership is exclusive per install (2026-07-08).** A push token is a
  per-INSTALL identifier, so `POST /api/devices/register` first REAPS the same
  token from any OTHER user (`DELETE FROM device_tokens WHERE token = ? AND
  user_id <> ?`, batched atomically with the upsert) before claiming it for the
  caller — closing the shared/handed-down-device leak where a token re-registered
  under a second account left a row under BOTH, delivering the prior user's push
  content (budget/anomaly/coach messages) to whoever now holds the phone. The
  reap is NOT platform-scoped (the leak is per physical token); it mirrors the
  Web-Push endpoint reassign in `lib/push/subscriptions.ts`. Mobile `signOut`
  ALSO best-effort unregisters the current device token first
  (`unregisterThisDeviceToken`, `mobile/stores/auth.ts`) as defense-in-depth —
  self-contained + swallowed, never blocks logout. Migration
  `0018_device_tokens`'s header comment ("Same physical device on a different
  account is a different row") is now behaviorally SUPERSEDED by this app-level
  reap: the `UNIQUE(user_id, platform, token)` index is unchanged, but register
  deletes a prior owner's row for the token on re-registration (the migration
  file is historical/immutable — the current behavior lives here). The `0019`
  retention-job TODO in that migration is DELIBERATELY unbuilt (accepted
  2026-07-08): three inline paths already bound accumulation — every push
  fan-out deletes `UNREGISTERED`/`INVALID_ARGUMENT` rows, register steals the
  token from a prior owner, and the mobile `signOut` unregister covers idle
  logout — so a cron would only reap rows of users who never receive another
  push. Revisit if `device_tokens` row counts ever become a real cost/size
  signal; until then this is a documented non-goal, not forgotten debt.
- Transport: FCM HTTP v1 (Android native + iOS via FCM→APNs proxy). Auth via
  `FCM_SERVICE_ACCOUNT_JSON` (base64 or raw). Dispatch in `lib/notifications/push.ts`.
- Every `notify()` push carries `data.type` (the NotificationType) — the
  mobile client routes taps and labels its `push_notification_received` /
  `push_notification_tapped` analytics by it. Don't remove it.
- **Android channels (Gap 12):** `androidChannelForType` in
  `lib/notifications/push.ts` maps the type onto one of three channel ids —
  `budget-alerts` (budget thresholds, spending anomaly, recurring detected,
  monthly report), `coach-activity` (coach message/connect/disconnect,
  `coach_invoice`), `account` (everything else: Plaid health, billing incl.
  `subscription_superseded`, security, lifecycle) —
  sent as `android.notification.channel_id`. The mobile client creates the
  matching channels (plus legacy `default`) in
  `mobile/lib/push.ts registerForPushNotifications`; the two maps MUST stay
  in lockstep — Android silently drops a message addressed to a channel the
  app never created. All four channels are created at `AndroidImportance.HIGH`
  so notifications appear as a heads-up "pop up" banner — `IMPORTANCE.DEFAULT`
  only files them silently in the shade. Android locks a channel's importance
  at creation time, so raising it later only affects fresh installs (a device
  that already created a channel at the old importance needs a reinstall /
  data-clear to pick up the change).
- **Foreground presentation (mobile):** `mobile/lib/push.ts` registers a
  module-level `Notifications.setNotificationHandler` returning
  `shouldShowBanner/shouldShowList/shouldPlaySound: true` (+ Android priority
  HIGH). Without it, expo-notifications drops a push that arrives while the app
  is FOREGROUNDED — the OS only auto-displays the FCM `notification` block when
  the app is backgrounded/killed. Symptom if removed: in-app notifications work
  but nothing pops up as a system notification while the app is open.
- **Consumer-side cron notifications also reach native (2026-06-25):**
  `deliverNotification` (`src/workers/push-delivery.ts`) — the path every
  fanout cron uses (bill reminders, weekly digest, daily Safe-to-Spend, …) —
  now fans out to the live DO, Web Push, AND native push (`maybeNativePush` →
  `dispatchPushIfTokens`), each independently best-effort.
  Before this, cron-originated notifications reached open tabs + web push but
  never a registered device (only the main worker's `notify()` did FCM). No
  double-send risk: no path runs both `notify()` and `deliverNotification`.
  Requires `FCM_SERVICE_ACCOUNT_JSON` on the CONSUMER worker (no-op without it).
- **No quiet hours (removed 2026-07-07):** pushes send whenever their event
  fires, regardless of the recipient's local time. The former 22:00–07:00
  quiet-hours gate (`lib/push/quiet-hours.ts` + its urgent-type bypass) was
  deleted; per-channel pref toggles are the only send/no-send controls.
  **Producer-side send windows (2026-07-09) are timing-SHAPING, not a gate:**
  the three high-frequency fanout push producers (daily-safe-to-spend,
  weekly-digest, wins) enqueue with a per-user CF Queues `delaySeconds`
  (`sendWindowDelaySeconds`, fanout-producer.ts) that shifts delivery into
  09:00–20:59 in `profiles.preferred_timezone` — nothing is ever dropped,
  and event-driven pushes (threshold/anomaly/reauth) stay immediate. See
  [engagement-and-progress.md](engagement-and-progress.md) §Delivery timing.
- **Win of the Week bell/push leg (2026-07-09):** `winOneUser` (wins.ts)
  writes a `system` row (`metadata.subtype:"win_of_week"`, deterministic id
  `win_week_<sha(user|weekStart)>`) + `deliverNotification` on first insert,
  gated by `milestones_enabled`; the Friday email keeps its separate
  `email_wins_enabled` gate. Previously the win was the one weekly
  engagement type with no in-app/push delivery.
- **Winback push complement (Gap 12):** the day-1 and day-7 winback stages
  also send a native push directly via `dispatchPushIfTokens` from the
  consumer cron (day 7 reuses the AI observation as the body; day 30 is
  email-only by design). Requires `FCM_SERVICE_ACCOUNT_JSON` on the CONSUMER
  worker (no-op without it).

### Web push
- VAPID: `/api/push/vapid`, `/api/push/subscribe`; `/api/notifications/token`.

## Optimistic mutation pattern (UI contract)

Every user-initiated mutation: (1) optimistically update local state, (2) call the
Server Action, (3) on success rely on the action's `revalidatePath()` +
`router.refresh()` if needed, (4) on error roll back + `toast.error`. Reference:
`TransactionRow.handleCategoryChange`.

## Weekly digest (2026-06-12)

The Sunday "your week with money" recap —
[src/workers/cron/weekly-digest.ts](../src/workers/cron/weekly-digest.ts),
fired by the 09:00 UTC dispatcher on `dayOfWeek === 0` (per the dispatcher's
rule it is NOT a new wrangler cron entry), fanned out as `weekly_digest`
messages.

- **Deterministic — no model call.** Composes from data other jobs already
  produced: week-over-week spend (household-scoped, transfer-excluded,
  one-offs INCLUDED — it's a story, not a budget judgment, so it deliberately
  does NOT use `budgetSpendExclusionClause`), top category (id→name lookup
  that resolves archived rows), Monday's budget-health score + delta, and
  Friday's win. No `ai_opt_out` gate needed.
- **Quiet weeks are skipped** (zero spend → no digest). Hollow digests are
  worse than silence — same principle as the wins cron.
- **Delivery follows the bill-reminders pattern:** direct
  `weekly_digest_enabled` pref check (migration 0101, opt-out default ON,
  toggle on both platforms' notification settings), a `system`-type
  notification row with `metadata.subtype = "weekly_digest"`, deterministic
  id `weekly_digest_<sha(user|week)>` + INSERT OR IGNORE, push
  (`deliverNotification`) only on first insert — a queue retry never
  double-sends.
- The prefs wire field `weeklyDigestEnabled` is `.optional()` in the shared
  schema (older app builds parse old responses; mobile renders `?? true`).

## Daily Safe-to-Spend summary (2026-06-25)

The daily-return engagement hook —
[src/workers/cron/daily-safe-to-spend.ts](../src/workers/cron/daily-safe-to-spend.ts),
fired by the 09:00 UTC dispatcher **every day** (per the dispatcher's rule it
is NOT a new wrangler cron entry), fanned out as `daily_safe_to_spend` messages.

- **One canonical number.** The figure comes from
  [lib/budget/safe-to-spend.ts](../lib/budget/safe-to-spend.ts)
  (`computeSafeToSpend`), the SAME helper the mobile dashboard hero
  (`/api/mobile/dashboard`) calls — so the push can never disagree with the
  app. Adding a third copy of this math is forbidden; both surfaces read the
  helper. For PYF users the override subtracts BUDGET-JUDGMENT spend
  (one-offs excluded — the same basis as the PYF budget page; see
  [budget-methods.md](budget-methods.md) §Pay Yourself First), so marking a
  transaction one-off can't make the push disagree with the page. The push
  is still a point-in-time snapshot: a bank sync landing after the morning
  send legitimately moves the app's number for the rest of the day.
- **No-activity days are skipped** (zero income AND zero spend this month → no
  push). A Safe-to-Spend figure built from no data is noise — same
  hollow-is-worse-than-silence principle as the digest/wins crons.
- **Delivery follows the weekly-digest pattern:** direct `daily_summary_enabled`
  pref check (migration 0110, opt-out default ON, toggle on both platforms'
  notification settings), a `system`-type notification row with
  `metadata.subtype = "daily_safe_to_spend"`, deterministic id
  `daily_sts_<sha(user|day)>` + INSERT OR IGNORE, push (`deliverNotification`)
  only on first insert.
- **Producer eligibility includes the platform admin** via the shared
  `ENGAGEMENT_ELIGIBLE_SQL` fragment (founder-bypass site (5) — see
  [background-jobs-and-workers.md](background-jobs-and-workers.md) §fanout).
- **Negative copy states the composition, branched by source (2026-07-09).**
  The default figure nets month-to-date income against spend + upcoming bills +
  goal set-asides, so a negative day reads "Spending plus upcoming bills put
  you $X past this month's income so far" — the old "You're $X over your
  safe-to-spend" was read as an overspending accusation (the "$23,792 over"
  incident, where the $X was a dead Plaid stream, not spending — see
  [plaid-integration.md](plaid-integration.md) §Recurring streams). PYF keeps
  overspend phrasing ("You've spent $X more than your available-to-spend")
  because its figure IS spend against the allowance.
- The prefs wire field `dailySummaryEnabled` is `.optional()` in the shared
  schema (same forward-compat reason as `weeklyDigestEnabled`).
- **Frequency note:** default ON to match the opt-out model, but a daily push is
  the most frequent channel — the per-day dedup and the no-activity skip are
  the guards that keep it from feeling spammy. If it ever proves too
  aggressive, flip the column default OFF rather than removing the feature.

## Milestone celebrations (2026-07-07, growth WS-4)

Server-side bell + push for the product's highest-emotion moments — previously
client-only (the goals confetti, the net-worth banner), so a user not looking
at the screen never saw them. Four `NotificationType`s (migration 0119 CHECK
rebuild): `goal_completed`, `goal_halfway`, `debt_paid_off`,
`net_worth_milestone`.

- **One master pref** `milestones_enabled` (migration 0120, opt-out default ON,
  toggle on both platforms; wire field `milestonesEnabled` is `.optional()` in
  the shared schema). Gated inside `notify()` via `gateForNotificationType`.
- **Once-ever dedupe** via deterministic ids: `goal-complete-<goalId>`,
  `goal-halfway-<goalId>`, `debt-paidoff-<debtId>`, `networth-<rungCents>` — a
  re-crossing after a withdrawal/charge can never re-fire.
- **Goal seams** call `celebrateGoalProgress`
  ([lib/celebrations.ts](../lib/celebrations.ts)) fire-and-forget after the
  status flip: the contribute route, the contribution-edit recompute, the
  round-up route, and the web round-up action. The pure decision
  (`goalCelebrationFor`) fires `completed` on crossing the target and
  `halfway` on crossing 50% upward short of completion. Recipient = the
  ACTING user. Link-driven goal increments (transaction-links,
  bucket target-links) deliberately do NOT celebrate — they also don't flip
  goal status today (pre-existing behavior).
- **Debt seams** call `celebrateDebtPaidOff` from the pay route + the
  payment-edit route when the balance crosses to exactly 0 (manual debts only —
  account-linked debts derive their balance live and have no payment seam).
- **Net-worth ladder crossings** come from the Monday 09:00 cron
  ([src/workers/cron/net-worth-milestones.ts](../src/workers/cron/net-worth-milestones.ts)),
  which scans candidates and fans out one message per user via the fanout
  queue (2026-07-10 — was an inline per-user loop; the consumer runs
  `netWorthMilestoneOneUser`): recompute household net worth via the
  canonical `loadHouseholdNetWorth`, compare against snapshot history with
  `detectNetWorthMilestone`, notify on LADDER rungs only — all-time highs stay
  banner-only (a rising month would push weekly). Candidates = users with a
  snapshot touched in the last 90
  days; household members qualify independently.
- **Android channel `milestones`** on both maps (server
  `lib/notifications/push.ts` + mobile `mobile/lib/push.ts`, created at
  registration); mobile tap-routing: goals / debts / net-worth screens.
- Milestone pushes go out whenever they fire — including the Monday 09:00 UTC
  net-worth cron, which lands overnight US time. Celebrations are rare and
  once-ever; the user-level off-switch is the `milestones_enabled` toggle.
  (This matches the platform-wide rule since 2026-07-07: no quiet hours on any
  push.)
- **Migration 0119 also fixed a latent bug:** the CHECK constraint hadn't been
  rebuilt since 0077, so `coach_message`, `coach_invoice`, and
  `subscription_superseded` bell/push inserts were silently failing the
  constraint inside notify()'s catch (emails unaffected). The constraint is
  now back in lockstep with `lib/types/db.ts` (and `src/db/schema/notifs.sql`
  carries a lockstep note).

## Compound Wrapped (2026-07-07, growth WS-14)

Year-in-review, delivered late December, computed at READ time (nothing
persisted except the opt-in share snapshot below):
[lib/reports/annual.ts](../lib/reports/annual.ts)
(`computeAnnualWrapped` — household-scoped, same canonical
transfer/reward-exclusion + ledger-seam patterns as the monthly report;
savings rate here = tracked income vs tracked spend, clamped 0–100).

- **Surfaces:** `/app/wrapped` (previous year through January, current year
  otherwise — `currentWrappedYear`; hidden below `MIN_WRAPPED_MONTHS = 3`
  active months) + `GET /api/wrapped?year=` (mobile mirror; native screen
  `mobile/app/(app)/wrapped.tsx` shipped 2026-07-09 — same
  `currentWrappedYear` default, reached from the reports list + the December
  push routing) + `GET /api/wrapped/card` (Satori share image,
  authenticated) + the public share page below.
- **Share card is privacy-safe by DEFAULT:** dollar figures render only with
  the explicit `amounts=1` opt-in — the default card shows counts and
  percentages, never balances. This default is load-bearing, not polish.
- **Public share LINK (2026-07-09) — explicit, opt-in, revocable.**
  `/wrapped/share/<token>` renders logged-out from a `wrapped_shares` row
  (compound-core, migration 0126; helpers
  [lib/mutations/wrapped-share.ts](../lib/mutations/wrapped-share.ts)).
  Invariants (enforced in the helper, pinned by
  `__tests__/lib/wrapped-share.test.ts`):
  - **Whitelist only** (`wrappedShareSnapshotSchema`): year, months active,
    transaction count, savings-rate %, goals completed, wins celebrated,
    paid-down-debt and net-worth-grew as DIRECTIONS (booleans — never
    amounts), the methodology-neutral method label
    (`BUDGET_METHOD_INFO[m].name` via `resolveClientBudgetMethod`), and
    playful superlatives derived from those numbers. NEVER dollar amounts,
    account/institution names, merchants, category names (`topCategory` is
    deliberately excluded — a category name can itself be sensitive), or the
    sharer's name. Adding a snapshot field is a privacy decision, not
    plumbing.
  - **Frozen at share time:** the snapshot is STORED JSON — the public page
    never re-derives, so later data changes can't leak. Reads re-parse the
    stored JSON through the whitelist schema (unknown keys stripped —
    defense in depth).
  - **Token = row id:** 64 hex chars from crypto `randomBytes(32)`
    (unguessable); reads regex-guard the format before any DB hit.
  - **Revocable:** unshare stamps `revoked_at` (rows are history, never
    deleted) → the public page 404s via `notFound()`. A partial unique index
    allows ONE active share per (user, year); create is IDEMPOTENT while
    active (a posted URL never silently changes), and re-sharing after a
    revoke mints a fresh token + re-freezes from data as of now.
  - **One writer, both clients:** the web Server Actions
    (`app/(app)/app/wrapped/actions.ts`) and the REST mirror
    (`GET/POST/DELETE /api/wrapped/share`; stable error code
    `wrapped_not_ready`) call the same helpers; mobile hands the URL to the
    native share sheet (`Share.share`).
  - **Public page:** noindex, marketing-styled (light-only like the
    marketing zone), signup CTA with `utm_source=wrapped-share`, static
    `/og-image.png` OG image (no dynamic OG generation). Analytics:
    `wrapped_share_created`/`_revoked` fire at the shared seam,
    `wrapped_share_viewed` anonymously (year only). Audit actions:
    `wrapped_share.created` / `wrapped_share.revoked`.
- **Cron** ([src/workers/cron/wrapped.ts](../src/workers/cron/wrapped.ts)):
  the 09:00 dispatcher fires the producer daily **Dec 26–31**, which scans and
  fans out one message per candidate via the fanout queue (2026-07-10 — was
  an inline per-user loop); per-user once-ever dedupe
  (`wrapped-<year>-<userId>`, `system` type + `metadata.subtype "wrapped"` —
  the userId was added 2026-07-10, closing the one producer still hashing a
  year-only id, which collided across users on the global notifications PK)
  turns the repeats into free retries. Gates: active/trialing sub +
  onboarding completed, ≥3 active months in the year (cheap ledger count —
  the full aggregation only runs when the page is opened), in-app/push via
  `milestones_enabled`, and the email leg additionally via
  `email_wins_enabled` with the wins unsubscribe channel (Wrapped is the
  year-scale win email; type `wrapped` on the email queue, Resend path —
  NOT added to the Cloudflare MARKETING_TYPES split).

## Edge cases & rationale

- **`pushInvalidate` is post-commit only** — pushing before commit would refresh
  clients into stale reads.
- **Push has no flag** because the old `lib/features.ts` / `feature_flags` system
  was removed (moved to Cloudflare Flagship, which currently has no in-code
  readers). Don't add a flag check expecting one to exist.

## Implemented by

- `src/workers/notification-hub.ts` — the DO; `src/workers/push-delivery.ts`
- `lib/realtime.ts` — `pushInvalidate`
- `components/portal/RealtimeMount.tsx`, `components/portal/NotificationsBell/`
- `lib/hooks/useNotificationStream.ts` — `useNotificationStream`
- `lib/notifications.ts` — `notify()`; `lib/notifications/push.ts` —
  `dispatchPushIfTokens`
- `lib/email.ts` — `trackedSend` + every typed send helper (the Resend send
  paths); `lib/email/cloudflare-send.ts` — Cloudflare Email Sending wrapper
  (digests + admin alerts, Resend fallback); `lib/email/templates/` —
  HTML/text template renderers; `lib/email/plan-limit.ts` — shared Resend
  plan-limit/kill-switch
- `app/api/{notifications,devices,push}/*`, `app/api/webhooks/resend/route.ts`

## Tests

- `__tests__/` notification/push/email suites (jest)
