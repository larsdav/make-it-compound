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

## Where each event fires

**Activation funnel** (queryable as a sequence per index1=userId):
- `onboarding_started` — first forward step in the wizard (`app/(app)/app/onboarding/actions.ts`)
- `onboarding_step_completed` (metadata.step) — every forward step transition
- `onboarding_plaid_connected` — Plaid exchange success while onboarding incomplete (`app/api/plaid/exchange/route.ts`)
- `onboarding_budget_created` — user's first-ever budget row (`app/(app)/_actions/budget.ts`)
- `onboarding_completed` — `completeOnboarding()`
- `onboarding_skipped` (metadata.step="plaid") — "Skip for now" on the bank step

**Auth:** `magic_link_sent` (sign-in + signup actions, anonymous,
metadata.surface), `login_completed` (`lib/auth/post-login.ts`), `logout`
(`app/api/auth/sign-out`).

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

**Billing** (Stripe webhook, both consumer + coach branches):
`subscription_started` + `trial_started` on `customer.subscription.created`;
`monthly_plan_selected`/`annual_plan_selected` on consumer creation;
`subscription_upgraded`/`subscription_downgraded` on plan change (consumer:
monthly↔annual; coach: starter<growth<pro rank); `subscription_cancelled` on
`customer.subscription.deleted`; `subscription_payment_failed` on
`invoice.payment_failed`.

**Ask Compound:** `ask_off_topic` — fired in `lib/ai/ask.ts` when the classify
step returns `intent:"off_topic"` and the request short-circuits (no answer
call). Carries userId ONLY — the question text is never included in any event
(and never logged; the classify cache is keyed by a sha256 hash).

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
