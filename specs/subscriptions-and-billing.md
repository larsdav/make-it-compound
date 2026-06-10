# Subscriptions & Billing

## Purpose

Two parallel Stripe-billed surfaces gate access to the app: consumer
subscriptions (`subscriptions`, $12/mo or $99/yr) and coach subscriptions
(`coach_subscriptions`, $49/$99/$199/mo). A single gate function, `gateForApp`,
decides `/app/*` access from BOTH rows, honoring that coach plans bundle the
consumer app and that households share one subscription.

## Invariants

- **Subscription writes come from exactly one source: the Stripe webhook**
  (`/api/webhooks/stripe`) using the service-role key. Client-supplied status is
  never trusted. `coach_subscriptions` and `client_invitations` are
  service-role-write-only at the RLS layer too.
- **Every `/app/*` request runs `gateForApp()`** over both the `subscriptions`
  and `coach_subscriptions` rows for the user. Active statuses: `trialing`,
  `active` → allow. `past_due` → redirect `/app/settings/billing` with banner.
  `cancelled` / `paused` → redirect `/pricing`.
- **`/app/onboarding` and `/app/settings/billing` are always reachable** even when
  gated, so users can finish setup or fix payment.
- **Coach plans bundle the consumer app.** An `active`/`trialing`
  `coach_subscriptions` row grants `/app/*` regardless of consumer-sub state.
  Coach trial expiry is honored the same way as a consumer trial. Marketing must
  say "Includes your own Compound subscription."
- **Webhook idempotency.** Every Stripe event is deduped via
  `webhook_events.payload_hash = event.id`. Replays are no-ops.
- **Price IDs route to the correct table.** `subscriptionKindForPriceId()`
  classifies each event as consumer vs coach and writes the right table. A coach
  price never lands in `subscriptions` and vice-versa.
- **Prices/caps have a single source of truth.** Coach tiers + client caps are
  defined ONCE in `lib/coach/plans.ts` (`COACH_PLANS`). Consumer display prices
  live in `app/(main)/_home/pricing-constants.ts`. Stripe is the billing truth —
  displayed amounts MUST match the live Stripe price the env var points to.

## Data model

- `subscriptions` — one row per user; consumer billing. Columns include
  `status`, `current_period_ends_at`, `cancel_at_period_end` (migration 0072).
  Read on every `/app/*` request.
- `coach_subscriptions` — parallel B2B billing, keyed by the same user id.
  `covers_client_subscriptions` (default 0) exists but is currently **unread**
  (planned Pro perk — see below).
- `webhook_events` (compound-audit) — idempotency ledger (`payload_hash`).
- Stripe price env vars: `STRIPE_MONTHLY_PRICE_ID`, `STRIPE_ANNUAL_PRICE_ID`,
  `STRIPE_COACH_STARTER_PRICE_ID`, `STRIPE_COACH_GROWTH_PRICE_ID`,
  `STRIPE_COACH_PRO_PRICE_ID`.

### Plans

| Plan | Price/mo | Cap | Env var |
|---|---|---|---|
| Individual monthly | $12 | — | `STRIPE_MONTHLY_PRICE_ID` |
| Individual annual | $99/yr | — | `STRIPE_ANNUAL_PRICE_ID` |
| Coach Starter | $49 | 10 clients | `STRIPE_COACH_STARTER_PRICE_ID` |
| Coach Growth | $99 | 30 clients | `STRIPE_COACH_GROWTH_PRICE_ID` |
| Coach Pro | $199 | unlimited (100k index cap) | `STRIPE_COACH_PRO_PRICE_ID` |

## Flows

### Stripe webhook events handled (`/api/webhooks/stripe`)
- `customer.subscription.created/updated` → upsert subscription row (correct
  table per price id). A set `pause_collection` maps to local status `paused`
  (consumer pause flow) even though Stripe keeps the status `active`.
- `customer.subscription.deleted` → mark cancelled **and** call
  `revokeAllUserPlaidItems(userId, reason)` to stop paying Plaid per-item for a
  cancelled customer. Coach branch additionally runs
  `endCoachClientRelationships` (connections → removed, pending invitations →
  revoked, client notification emails queued).
- `invoice.payment_succeeded` → bump `current_period_ends_at`; send renewed email
  on `billing_reason=subscription_cycle`.
- `invoice.payment_failed` → set `past_due`; send payment-failed email; fire
  `notify(type: subscription_payment_failed)` (in-app bell + WebSocket + native
  push, deduped per invoice id so Stripe retries don't re-alert; deep-links to
  `/app/settings/billing`).
- `customer.subscription.trial_will_end` → send trial-ending reminder.

### Checkout / portal
- Consumer: `/api/stripe/checkout`, `/api/stripe/portal`.
- Coach: `/api/coach/stripe/checkout`, `/api/coach/stripe/portal`; coach UI at
  `/coach/settings/billing`. Coach plan is selected at `/coach/onboarding`.

### In-app cancellation flow (consumer)
- UI: `CancelSubscriptionFlow` on `/app/settings/billing` — reason capture →
  pause offer → confirmation. Portal cancel still works but captures no reason.
- **Reason is stored BEFORE the Stripe call.** `POST /api/stripe/cancel`
  validates `{ reason, details? }` (Zod, `lib/billing/cancellation.ts`), writes
  a hash-chained `subscription.cancel_requested` row to compound-audit via
  `recordCancellationReason` (THROWS on failure → 500, Stripe untouched), then
  schedules `cancel_at_period_end: true`. Analytics:
  `subscription_cancel_requested` with the reason as metadata; the webhook's
  `subscription_cancelled` remains the terminal event.
- **The route never writes the `subscriptions` row** — webhook stays the only
  subscription writer. Access continues until period end; Plaid revocation
  happens in the `customer.subscription.deleted` handler as before.
- **Pause offer:** `POST /api/stripe/pause` (`{ months: 1|2|3 }`) sets
  `pause_collection: { behavior: "void", resumes_at }` and clears any scheduled
  cancel. Deliberately NOT a Subscription Schedule — `pause_collection` is
  Stripe's documented pause mechanism for live subscriptions; a schedule would
  require release/rebuild and can reset period anchors. The webhook maps a set
  `pause_collection` to local status `paused` (gate suspends access; data and
  Plaid items untouched). Stripe auto-resumes at `resumes_at`;
  `POST /api/stripe/resume` (billing page button — always reachable) clears it
  early.
- **Win-back emails:** daily `runWinbackCron`
  (`src/workers/cron/winback.ts`, 09:00 UTC dispatcher) emails paid-then-
  cancelled users at +7 days ("We kept your data safe") and +30 days, via
  EMAIL_QUEUE (`type: "winback"`, marketing → List-Unsubscribe). Dedup via
  `notification_log` `winback:<stage>:%`; resubscribed users drop out because
  their row is no longer `cancelled`. Household-covered members and
  deletion-scheduled accounts are excluded.
- **Resubscription restores everything** — cancel never deletes data (only
  account deletion does); checkout from the billing page reactivates against
  the same user row.

### In-app cancellation flow (coach)
- UI: `CancelCoachPlanFlow` on `/coach/settings?tab=billing` — impact warning
  (active-client count + required acknowledgement checkbox) → reason → confirm.
- `POST /api/coach/stripe/cancel` re-enforces the acknowledgement server-side
  (409 `acknowledge_required` with `activeClients` if missing), stores the
  reason (`coach.subscription.cancel_requested`, before Stripe), then schedules
  cancel-at-period-end.
- When the subscription actually ends, the webhook's coach branch calls
  `endCoachClientRelationships`: pending+active `coach_connections` → `removed`
  (revoking coach↔client access both directions), pending `client_invitations`
  → `revoked`, and one `coach_cancelled_client_notice` email per active client
  via EMAIL_QUEUE — **never sent inline, never includes the reason**.
- Session notes are retained 90 days post-cancellation, then archived to R2 and
  deleted from D1 (see data-lifecycle-and-retention.md). A coach who
  resubscribes can re-invite previous clients normally.

## Edge cases & rationale

- **Household bundling breaks per-user cost assumptions.** A household bundles up
  to `MAX_HOUSEHOLD_MEMBERS` (6) people onto the owner's single subscription via
  `gateForApp`. Each member links their own Plaid accounts, so cost scales per
  member while revenue stays flat at one sub. The 6-member ceiling is enforced at
  BOTH invite and redemption in `lib/household.ts`. See
  [plaid-integration.md](plaid-integration.md) for the cost math.
- **Planned, not implemented: Pro "covers connected clients".**
  `coach_subscriptions.covers_client_subscriptions` exists but is unread. The
  Phase-1 plan (flip to 1 in webhook on Pro; `gateForApp` grants `/app` to that
  coach's connected clients; surface "Your coach covers your subscription") is
  documented in CLAUDE.md. Do not assume it is live.
- **Coaches must not pay twice.** The bundle exists specifically so a coach paying
  for the practice platform isn't also charged $12/mo for the app they use with
  clients.

## Implemented by

- `app/api/webhooks/stripe/route.ts` — the only subscription writer
- `lib/stripe.ts` — `subscriptionKindForPriceId`, `planForPriceId`,
  `verifyStripeSignature`
- `schemas/domain/subscription.ts` — `gateForApp` + coach-bundle logic
- `lib/coach/plans.ts` — `COACH_PLANS` (single source of caps/prices)
- `lib/coach/billing.ts` — `COACH_PLAN_DISPLAY`; `lib/coach/limits.ts` —
  `clientLimitForPlan`
- `app/(main)/_home/pricing-constants.ts` — consumer display prices
- `lib/household.ts` — `MAX_HOUSEHOLD_MEMBERS` enforcement
- `middleware.ts` — invokes the gate

## Tests

- `__tests__/` subscription/gating + webhook idempotency suites (jest)
