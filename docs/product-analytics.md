# Product Analytics — Cloudflare Analytics Engine

Event tracking for product metrics (funnels, activation, billing) with no
third-party analytics dependency. Distinct from infrastructure metrics:

| Helper | File | Purpose |
|---|---|---|
| `track(env, event, opts)` | [lib/analytics/track.ts](../lib/analytics/track.ts) | User-action events (this doc) |
| `writeMetric(env, name, opts)` | [lib/analytics/metric.ts](../lib/analytics/metric.ts) | System health counters (sync outcomes, AI spend) |

Both write to the same `ANALYTICS` binding (dataset `compound_events`, dev:
`compound_events_dev`) declared in `wrangler.jsonc` + `wrangler.consumer.jsonc`.

## Datapoint schema (track)

| Slot | Value |
|---|---|
| blob1 | event name |
| blob2 | userId (UUID) or `"anonymous"` |
| blob3 | coachId or `""` |
| blob4 | metadata JSON (small, string values only) |
| blob5 | planTier (`monthly`/`annual`/`starter`/`growth`/`pro`) or `""` |
| double1 | value (default 1 — counts, cents, item counts) |
| index1 | userId or `"anonymous"` |

blob5 was **appended** in 2026-06 — never reorder blob1–blob4; existing
dashboard queries depend on those positions.

## Rules

- **Never await `track()`** — `writeDataPoint` is synchronous and non-blocking;
  the helper no-ops when the binding is absent and never throws.
- **No PII** — no emails, names, IPs, merchant strings or amounts that could
  identify a person. UserId (UUID) is acceptable. `magic_link_sent` is
  deliberately anonymous (pre-auth, only the email is known).
- Adding an event = add to the `CompoundEvent` union + fire it at the seam
  (shared lib helper where possible, so web + REST mirror both emit).
- **Method-aware events** (dotted names like `onboarding.method_selected`) are
  NOT fired through `track()` directly — they go through `trackEvent()` in
  [lib/analytics/events.ts](../lib/analytics/events.ts), which Zod-validates
  the payload (an invalid payload is logged and dropped, never written) and
  maps it onto the blob slots. See "Method-aware events (Gap 4)" below.

## Where each event fires

**Activation funnel** (queryable as a sequence per index1=userId):
- `onboarding_started` — first forward step in the wizard (`app/(app)/app/onboarding/actions.ts`)
- `onboarding_step_completed` (metadata.step) — every forward step transition.
  Steps are 0–2 since 2026-06-12 (Welcome, Profile, Accounts — the standalone
  "Done" step was removed; the Accounts step completes onboarding directly,
  so rows with step=3 predate that change)
- `onboarding_plaid_connected` — Plaid exchange success while onboarding incomplete (`app/api/plaid/exchange/route.ts`)
- `onboarding_budget_created` — user's first-ever budget row (`app/(app)/_actions/budget.ts`)
- `onboarding_completed` — `completeOnboarding()`
- `onboarding_skipped` (metadata.step="plaid") — "Skip for now" on the bank step

**Auth:** `magic_link_sent` (sign-in + signup actions, anonymous,
metadata.surface), `login_completed` (`lib/auth/post-login.ts`), `logout`
(`app/api/auth/sign-out`), `signup_attributed` (`lib/auth/post-login.ts`,
fires once per account at first profile creation; metadata = sanitized
utm source/medium/campaign + referrer host + the self-reported
"how did you hear about us" value from `lib/attribution.ts` — never a full
URL; backing table `signup_attribution`, migration 0117).

**Plaid:** `plaid_connected` (+account count), `plaid_reconnected` (idempotent
re-link of an existing item), `plaid_connection_failed` (exchange/persist
failures, metadata.stage+code), `plaid_item_removed` (user disconnect route).

**Budget/transactions:** `budget_viewed` (budget page RSC),
`budget_category_edited` (upsertBudgets, value=rows), `transaction_categorized`
(web action + `/api/transactions/[id]` + bulk, metadata.surface),
`transaction_categorized_ai` (consumer sync, value=AI-categorized count).

**Coach:** `coach_applied` (submitCoachApplication), `coach_approved`
(approveCoachApplication), `coach_client_invited` (createCoachInvitation —
covers single, bulk and resend-free creation paths), `coach_client_invitation_accepted`
(redeemInvitation — covers post-login cookie + accept-invite paths),
`coach_session_note_created` (createSessionNote), `coach_client_dashboard_viewed`
(coach client page RSC, admin-bypass views excluded).

**Billing** (Paddle webhook, both consumer + coach branches):
`subscription_started` + `trial_started` on `customer.subscription.created`;
`monthly_plan_selected`/`annual_plan_selected` on consumer creation;
`subscription_upgraded`/`subscription_downgraded` on plan change (consumer:
monthly↔annual; coach: starter<growth<pro rank); `subscription_cancelled` on
`customer.subscription.deleted`; `subscription_payment_failed` on
`invoice.payment_failed`; `subscription_reactivated` (Gap 5) when a consumer
subscription transitions back to active/trialing from a locally-cancelled row
(metadata: `expired` — saved setup past the 12-month window —
and `needs_plaid_reconnect`).

**Ask Compound:** `ask_off_topic` — fired in `lib/ai/ask.ts` when the classify
step returns `intent:"off_topic"` and the request short-circuits (no answer
call). Carries userId ONLY — the question text is never included in any event
(and never logged; the classify cache is keyed by a sha256 hash).

**Mobile app lifecycle (Gap 12)** — client-emitted via `POST
/api/analytics/event` (CLIENT_EVENTS allowlist; the route stamps
`surface:"mobile"`):
- `app_opened` (metadata.cold_start) — root `_layout.tsx` mount
- `app_foregrounded` (metadata.minutes_since_background) — AppState
  background→active transition in the root layout
- `push_notification_received` (metadata.notification_type) — foreground
  receipt only (background receipts run no JS; they're countable when tapped)
- `push_notification_tapped` (metadata.notification_type +
  screen_navigated_to) — tap handler incl. cold-start taps
- `dashboard_tab_switched` (metadata.from_tab + to_tab) — `TabBar` onPress
  (consumer + coach tabs)

**Pre-existing events** (goal_created, share_link_*, health_score_viewed,
win/insight dismissals, report/nudge events) are unchanged.

Client-only error displays (Plaid Link onExit, payment form errors) are
intentionally **not** beaconed to a public tracking endpoint (spam vector);
the server-side failure events above carry the same signal.

## Querying

Workers Analytics Engine SQL API (see lib/analytics/metric.ts header for the
`_sample_interval` pattern), e.g. activation funnel for the last 30 days:

```sql
SELECT blob1 AS event, COUNT(DISTINCT index1) AS users
FROM compound_events
WHERE timestamp > NOW() - INTERVAL '30' DAY
  AND blob1 IN ('onboarding_started','onboarding_plaid_connected',
                'onboarding_budget_created','onboarding_completed')
GROUP BY blob1
```

`/api/admin/analytics-test` emits a marker event and reads it back — use it to
verify the pipeline end-to-end.

## Method-aware events (Gap 4)

Vocabulary + Zod payload schemas: [lib/analytics/events.ts](../lib/analytics/events.ts).
Emit via `trackEvent(env, name, payload)` only. Datapoint mapping: blob1 =
event name; blob2/index1 = primary actor (`user_id` → `owner_id` →
`client_id` → `coach_id` precedence); blob3 = `coach_id`; blob4 = all other
fields as JSON; double1 = the event's designated numeric field
(`VALUE_FIELDS`) or 1. Free-text user content never passes through: sinking
fund names and zero-based group names are allowlisted against the presets in
`lib/budget-methods/defaults.ts` (anything user-typed becomes `"custom"`).

**Where each fires:**

- **Onboarding funnel:** `onboarding.method_picker_viewed` (GET
  `/api/onboarding/method`; `/app/welcome-back` for the migration path),
  `onboarding.method_selected` (POST `/api/onboarding/method`; POST
  `/api/budget-method/initialize` = migration), `onboarding.step_completed`
  (each `/api/onboarding/*` step save — plan_ahead: fixed_bills 1 /
  daytoday_budget 2 / sinking_funds 3; zero_based: income 1 / categories 2;
  fifty_thirty_twenty: income 1 / percentages 2 / categories 3; custom:
  income 1), `onboarding.completed` (the four complete routes via
  `trackBudgetSetupCompleted` in `lib/budget-methods/setup-analytics.ts`),
  `onboarding.abandoned` (daily cron).
- **Method change/restore:** `method.changed` (POST `/api/budget-method/change`;
  the coach client-override route when `forceReset`), `method.restore_offered`
  (change route when a restorable prior setup exists), `method.restored`
  (POST `/api/budget-method/restore`). `method.restore_declined` is NEVER
  emitted — declining is pure client navigation (no beacon by policy); derive
  it as `restore_offered − restored`.
- **Household:** `household.invite_sent` / `invite_accepted` /
  `partner_removed` / `partner_left` fire inside `lib/household.ts`
  (`createHouseholdInvitation`, `redeemHouseholdInvitation`,
  `removeHouseholdMember` with `removedBy` owner/self); `invite_expired` and
  `invite_reminder_sent` (48h-before-expiry reminder, token rotated) = daily
  cron.
- **Coach:** `coach.client_method_changed` (client budget-method override
  route), `coach.session_prep_generated` (session-prep route — covers cached,
  generated, and failed), `coach.nudge_sent` (setup-nudge route, incl.
  `rate_limited: true` hits).
- **Method-specific:** `sinking_fund.created` + `zero_based.category_added`
  fire on the onboarding saves for genuinely NEW rows only (the routes diff
  against the pre-replace list, since those screens clean-replace);
  `zero_based.transaction_categorized` (AI: `mapUnmappedTransactions` with
  per-row confidence; manual: the mappings route with `confidence: null`);
  `fifty_thirty_twenty.preset_selected` (percentages route — derived:
  exact 50/30/20 = `classic`, else `custom`; the named presets are reserved);
  `custom.template_created`/`template_updated` (coach methodology route) and
  `custom.client_override_applied` (override route).
  `sinking_fund.milestone_reached`, `zero_based.uncategorized_cleared`, and
  `fifty_thirty_twenty.bucket_over_target` are schema-reserved but NOT yet
  emitted — each needs a detector/endpoint that doesn't exist (see the
  comments in events.ts).
- **Envelope (Sprint 7):** `envelope.envelope_added` (onboarding envelopes
  save, genuinely-new names only, allowlisted via `analyticsEnvelopeName`);
  `envelope.transaction_categorized` (AI: `mapUnmappedTransactions` in
  `lib/budget-methods/envelope/categorize.ts` with per-row confidence;
  manual: POST `/api/envelope/mappings` with `confidence: null`);
  `envelope.month_rolled` (the `/api/envelope/summary` read, ONLY when
  `ensureEnvelopeMonth` actually materialized new ledger rows — at most once
  per month in practice; `negative_carry_count` is the strict-carry health
  signal).
- **Bucket → goal/debt links (migration 0099):** `bucket_link.created` /
  `bucket_link.removed` (POST/DELETE `/api/settings/budget/method-links`,
  owner-only; dimensions method + target_kind + apply_mode, no bucket/target
  names — PII); `bucket_link.applied` / `bucket_link.reversed` (the
  auto-apply seam in `lib/budget-methods/target-links.ts`, fired per ledger
  row written or reversed by a mapping change; `amount_cents` rides double1
  so applied volume is SUM-able).
- **Category links (migration 0098):** `method.category_link_created` /
  `method.category_link_removed` (POST/DELETE `/api/method-links`;
  dimension method only — no category/bucket names, PII; `back_applied`
  rides double1 on create so fill volume is SUM-able). Link-driven mapping
  writes reuse `zero_based.transaction_categorized` /
  `envelope.transaction_categorized` with `source: "rule"`.
- **Pay Yourself First (Sprint 6):** `pyf.target_set` (savings-target route —
  `target_pct` is always the percentage view so fixed/percentage targets stay
  comparable), `pyf.savings_transfer_detected` + `pyf.over_available` (the
  `/api/pay-yourself-first/summary` read path, deduped once per user per
  month via KV markers `pyf_evt:transfer|over:<userId>:<YYYY-MM>`),
  `pyf.transaction_flagged` (the flag route, flag-on only),
  `pyf.method_upgraded` (POST `/api/budget-method/change` when
  `from_method === 'pay_yourself_first'` — the on-ramp retention metric;
  `months_on_pyf` from the archived setup's created_at).
- **AI:** `ai.spending_summary_generated` (with latency; success=false = the
  neutral fallback ran), `ai.anomaly_detected` (`anomaly_type:
  "category_spike"` — the only detector today), `ai.re_engagement_sent`
  (`days_inactive` null until the queue message carries it) — all in
  `lib/ai/summaries/index.ts`.
- **Dashboard:** `dashboard.viewed` (web dashboard RSC + `/api/mobile/dashboard`,
  with `method` + `is_partner`), `dashboard.transaction_reassigned` (the three
  method mappings routes).
- **Migration:** `migration.interstitial_shown` (`/app/welcome-back` first
  stamp), `migration.completed` (`recordMigrationCompletionIfAny`),
  `migration.abandoned` (daily cron, 7 days post-prompt).

**Daily cron emitters** (`src/workers/cron/budget-method-events.ts`, part of
`runDailyCron`): time-derived events use sliding one-day windows on the
trigger timestamp so each row fires exactly once — `onboarding.abandoned`
(setup incomplete, created 24–48h ago), `household.invite_expired` (expired
in the last day), `migration.abandoned` (prompted 7–8 days ago, no completed
setup). A missed cron night drops that night's events. `onboarding.nudge_sent`
(src/workers/cron/onboarding-nudge.ts) fires when the companion "finish your
setup" email actually goes out — same window, but once per user ever
(notification_log dedupe), so nudge→completion conversion is queryable
against `onboarding.completed`.

**Dashboard queries:** [lib/analytics/queries.ts](../lib/analytics/queries.ts)
defines 7 typed SQL builders for the CF Analytics Engine SQL API (onboarding
completion rate by method, method distribution, abandonment by step, change
transitions, household adoption, session-prep usage, sinking-fund depth) —
not wired to any UI; run them against the account SQL endpoint.
