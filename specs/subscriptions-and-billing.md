# Subscriptions & Billing

## Purpose

Two parallel Paddle-billed surfaces gate access to the app: consumer
subscriptions (`subscriptions`, $12/mo or $120/yr) and coach subscriptions
(`coach_subscriptions`, $79/$159/$299/mo). A single gate function, `gateForApp`,
decides `/app/*` access from BOTH rows, honoring that coach plans bundle the
consumer app and that households share one subscription.

## Invariants

- **All processor interaction goes through the billing-provider abstraction**
  (`lib/billing` → `getBillingProvider()`), never a processor SDK directly.
  `BillingProvider` (`lib/billing/provider.ts`) owns BOTH seams: the OUTBOUND
  API surface — `resolvePriceRef`, `ensureCustomer`, `createCheckout`,
  `createPortalSession`, `scheduleCancelAtPeriodEnd`, `cancelImmediately`
  (account-deletion only — cancels NOW, no period-end grace; idempotent on
  already-cancelled/404), `pauseCollection`/`resumeCollection`,
  `syncSeatQuantity` — AND the INBOUND webhook
  (`parseWebhook` → `CanonicalBillingEvent`), so the webhook handler dispatches
  on processor-neutral events and the provider owns all processor-specific
  signature verification + field extraction.
  **Paddle is the sole provider** (`lib/billing/providers/paddle.ts`); Stripe
  was removed 2026-06-16 (`lib/stripe.ts` and `lib/billing/providers/stripe.ts`
  deleted, `/api/stripe/*` routes deleted). The interface is retained so a
  future second processor is a drop-in implementation, not a codebase-wide
  rewrite. `getBillingProvider()` resolves Paddle for any `BILLING_PROVIDER`
  value (incl. unset); a stale `"stripe"` value **throws loudly** rather than
  silently mis-billing. New billing code MUST call the provider, never read a
  processor-named price env var or add a processor SDK call site.
- **Subscription writes come from exactly one source: the billing webhook**
  (`/api/webhooks/paddle`) using the service-role key. The handler is
  processor-neutral — it acts on the `CanonicalBillingEvent` the provider
  parses, never raw Paddle JSON. Client-supplied status is never trusted.
  `coach_subscriptions` and `client_invitations` are service-role-write-only at
  the RLS layer too.
- **Provider refs are opaque and provider-neutral.** The
  `subscriptions`/`coach_subscriptions` ref columns are
  `billing_customer_ref` / `billing_subscription_ref` (renamed from the
  Stripe-era `stripe_customer_id` / `stripe_subscription_id` in migration
  0104, compound-core). They hold whatever opaque ref the active provider
  issues (Paddle ids today) — treat them as provider-neutral.
- **Every `/app/*` request runs `gateForApp()`** over both the `subscriptions`
  and `coach_subscriptions` rows for the user. Active statuses: `trialing`,
  `active` → allow. `past_due` → redirect `/app/settings/billing` with banner.
  `cancelled` (past period end) → redirect `/app/reactivate` (Gap 5
  post-cancellation landing: setup-saved messaging + inline checkout).
  `paused` → redirect `/pricing`.
- **`/app/onboarding`, `/app/settings/billing`, `/app/reactivate`, and
  `/app/household-coverage-ended` are always reachable** even when gated, so
  users can finish setup, fix payment, or resubscribe without a redirect loop.
- **Coach plans bundle the consumer app.** An `active`/`trialing`
  `coach_subscriptions` row grants `/app/*` regardless of consumer-sub state.
  Coach trial expiry is honored the same way as a consumer trial. Marketing must
  say "Includes your own Compound subscription."
- **Webhook idempotency.** Every event is deduped via
  `webhook_events.payload_hash = event.id` (the Paddle event id), scoped by
  `source = provider.id` (`"paddle"`). Replays are no-ops.
- **Price IDs route to the correct table.** The provider's inbound
  `classifyPaddlePrice()` (the reverse of `resolvePriceRef`) classifies each
  event's plan price as consumer vs coach and the handler writes the right
  table. A coach price never lands in `subscriptions` and vice-versa. On a
  multi-item subscription the seat add-on price classifies as `unknown` so
  `primaryPaddlePrice()` skips it and the PLAN item is the one classified.
- **Prices/caps have a single source of truth.** Coach tiers + client caps are
  defined ONCE in `lib/coach/plans.ts` (`COACH_PLANS`). Consumer display prices
  live in `app/(main)/_home/pricing-constants.ts`. The active provider is the
  billing truth — displayed amounts MUST match the live Paddle price the
  `PADDLE_*_PRICE_ID` env var points to.
- **The consumer trial is local, card-free, and `TRIAL_DAYS` = 34 days**
  (2026-06-12; was 7). `ensureSubscription` bootstraps a D1-only
  `free_trial`/`trialing` row at first auth (the one exception to
  webhook-only writes — there is no processor object behind it). Consumer
  checkout NEVER grants a second trial (`grantTrialDays` is the coach-only
  first-checkout knob; Paddle models trials on the Price). Expiry is enforced by
  `gateForApp` (authoritative) + the daily trial-emails cron (flips the row).
  The 34-day length guarantees every trialer crosses at least one
  calendar-month boundary — a budget app only proves itself over a full
  money cycle. The canonical constant is
  `schemas/domain/subscription.ts:TRIAL_DAYS`; marketing re-exports it via
  `pricing-constants.ts`; copy interpolates it (never hardcode the number).

## Data model

- `subscriptions` — one row per user; consumer billing. Columns include
  `status`, `current_period_ends_at`, `cancel_at_period_end` (migration 0072),
  `entitlement_lost_at` (migration 0103 — set-once non-granting-since stamp the
  Plaid reaper times revocation from). Read on every `/app/*` request.
- `coach_subscriptions` — parallel B2B billing, keyed by the same user id.
  `covers_client_subscriptions` (default 0) exists but is currently **unread**
  (planned Pro perk — see below).
- `webhook_events` (compound-audit) — idempotency ledger (`payload_hash` =
  event id, `source` = `"paddle"`).
- Paddle price env vars: `PADDLE_MONTHLY_PRICE_ID`, `PADDLE_ANNUAL_PRICE_ID`,
  `PADDLE_COACH_STARTER_PRICE_ID`, `PADDLE_COACH_GROWTH_PRICE_ID`,
  `PADDLE_COACH_PRO_PRICE_ID`, `PADDLE_COACH_SEAT_PRICE_ID` (sponsored-seat
  add-on). Resolved outbound via `provider.resolvePriceRef(key)` and inbound
  via `classifyPaddlePrice` — feature code never reads these directly.

### Plans (2026-06-12 repricing — sponsored seats included)

| Plan | Price/mo | Connection cap | Sponsored seats included | Env var |
|---|---|---|---|---|
| Individual monthly | $12 | — | — | `PADDLE_MONTHLY_PRICE_ID` |
| Individual annual | $120/yr | — | — | `PADDLE_ANNUAL_PRICE_ID` |
| Coach Starter | $79 | 10 clients | 10 | `PADDLE_COACH_STARTER_PRICE_ID` |
| Coach Growth | $159 | 30 clients | 30 | `PADDLE_COACH_GROWTH_PRICE_ID` |
| Coach Pro | $299 | unlimited (100k index cap) | 50 | `PADDLE_COACH_PRO_PRICE_ID` |

Seats beyond the included allotment bill at `COACH_SEAT_OVERAGE_USD` ($10/seat/
mo, floor $4 — see the COGS note in `lib/coach/plans.ts`) as a quantity on the
`PADDLE_COACH_SEAT_PRICE_ID` price attached to the coach's subscription.
(No legacy-price grandfathering: there were no paying coaches at the
2026-06-12 repricing.)

### Sponsored seats (2026-06-12)

A sponsored seat covers a connected client's consumer subscription. Single
implementation: [lib/coach/sponsorship.ts](../lib/coach/sponsorship.ts);
table `sponsored_seats` in compound-core (migration 0100 — gate reads it on
every cache miss, so it does NOT live in compound-sessions).

**Invariants:**
- **One active sponsorship per client** (partial unique index on
  `client_user_id WHERE status='active'`) — a client is never double-covered.
- **Coverage is a third gate source.** `gateForApp` allows a covered client
  regardless of their own `subscriptions` row (`sponsorCovered` option; the
  pure predicate `sponsorshipCovers` lives in
  `schemas/domain/subscription.ts` so middleware imports stay edge-light).
  Coverage = `status='active'`, OR ended (`revoked`/`lapsed`) within the
  **14-day grace window** (`SPONSORSHIP_GRACE_DAYS`) from `ended_at`.
- **Rows are never deleted** — revoke/lapse stamp `status` + `ended_at`.
  `revoked` = coach choice; `lapsed` = coach subscription ended (the
  webhook's coach-deleted branch calls `lapseSponsorshipsForCoach`).
- **Within the included allotment, the processor is never touched.** Only
  overage seats (active seats − `includedSponsoredSeats`) bill, as a quantity
  on the seat price (`syncSeatOverage` → `provider.syncSeatQuantity`). Overage
  requires a real (non-trial) coach subscription — a coach still on the Paddle
  trial can sponsor only up to the allotment (`seat_billing_unavailable`
  beyond it). A failed sync on sponsor ROLLS BACK the seat (never cover a
  client we can't bill for); on revoke it's best-effort (failure costs the
  coach, never the client).
- **Overage is added to the EXISTING subscription — no checkout redirect.**
  `syncSeatQuantity` resends the coach subscription's full `items[]` (Paddle
  replaces the array wholesale, so the plan item is preserved) with the seat
  item at the new quantity (dropped entirely at 0), using the card already on
  file. A non-charging INCREASE prorates to the next billing period
  (`prorated_next_billing_period`); a DECREASE/removal credits the proration
  (`do_not_bill`). The client-page sponsor control confirms before adding a
  billable seat (the panel's `confirming` step) and surfaces the no-redirect,
  charged-today mechanics in copy.
- **A sponsor-driven increase charges immediately AND verifies payment,
  fail-closed within the request.** `syncSeatOverage(coachId, { chargeNow:
  true })` PATCHes the quantity with `proration_billing_mode:
  prorated_immediately`, then **polls the subscription's latest transaction**
  to a terminal state (`pollSubscriptionChargeCompleted`, 6×). A
  collected/paid charge succeeds; a declined/timed-out charge reverts the
  quantity (`do_not_bill`) and throws `SeatPaymentDeclinedError`, so
  `sponsorClient` rolls back the seat row — the seat is never granted unpaid.
  The synchronous poll-confirm is what keeps the shared write→charge→
  rollback flow fail-closed without a provider-specific reordering of
  `sponsorClient`. A card decline returns the stable code `seat_payment_failed`
  (402); other billing failures stay `seat_billing_unavailable`. Background/
  reconcile + revoke callers omit `chargeNow` (increases ride the next
  invoice, decreases credit it). (Residual edge — Paddle collects AFTER our
  poll timeout — is rare; the reconcile-seats cron re-aligns quantity.)
- **Every status change busts the client's gate cache**
  (`invalidateGateCache`); a coach-sub status flip also busts all sponsored
  clients' gates (`invalidateSponsoredClientGates`, called from the webhook
  upsert).
- **A multi-item subscription resolves its plan by price classification, not
  item order** (`primaryPaddlePrice` skips the seat item, which classifies as
  `unknown`).
- **Gated previously-sponsored clients land on `/app/sponsorship-ended`**
  (always-allowed), not /pricing — data is kept; they can subscribe
  individually or get re-sponsored.
- A sponsored client who also self-pays keeps the normal billing UI so they
  can cancel their own subscription; sponsorship simply makes the renewal
  unnecessary.

**Surfaces:** coach client detail (web `SponsorshipPanel` + mobile section,
driven by optional `sponsoredSeat`/`seatUsage` fields on
`CoachClientDetailResponse`), coach settings billing tab (seat meter, GET
`/api/coach/seats`), consumer billing settings + mobile subscription screen
("Covered by your coach", boot `sponsorship` optional field),
`/app/sponsorship-ended`. Mutations: Server Actions in
`app/(coach)/coach/clients/[id]/sponsorship.actions.ts` + REST mirror
`POST/DELETE /api/coach/clients/[clientId]/sponsorship` — both call the same
lib helpers. **Stable codes** (`SPONSORSHIP_ERROR_CODES`):
`no_active_coach_subscription | not_connected_client | already_sponsored |
client_self_subscribed | seat_billing_unavailable | seat_payment_failed |
not_sponsored`. Analytics:
`coach_seat_sponsored/revoked/seats_lapsed`; audit:
`coach.seat_sponsored/seat_revoked/seats_lapsed`.

## Flows

### Webhook events handled (`/api/webhooks/paddle`)

The provider's `parseWebhook` maps raw Paddle events to canonical kinds the
handler dispatches on: `subscription.created/updated` → `subscription_upsert`,
`subscription.canceled` → `subscription_deleted`, `transaction.completed` →
`payment_succeeded` (`isRenewalCycle` from `origin === "subscription_recurring"`),
`transaction.payment_failed` → `payment_failed`, anything else → `unhandled`.
Paddle has **no `trial_will_end` equivalent** (trials lapse via a
`subscription.updated`), so the canonical `trial_will_end` event exists but
Paddle never emits it — the trial-ending reminder email does not fire on Paddle.

- `subscription_upsert` → upsert subscription row (correct table per the plan
  price's classification). Paddle's native `paused` status maps straight to
  local status `paused` (consumer pause flow). The `payment_succeeded` handler
  deliberately **excludes `trialing` rows** — Paddle fires
  `transaction.completed` for the $0 trial setup, which must NOT activate a
  trial (the `subscription.*` events own status; a 2026-06-16 incident showed a
  trialing coach wrongly flipped to active without this guard).
- `subscription_deleted` → mark cancelled **and** call
  `revokeAllUserPlaidItems(userId, reason)` to stop paying Plaid per-item for a
  cancelled customer, then run `applyCancellationLifecycle`
  (`lib/billing/cancellation-lifecycle.ts`, Gap 5): stamp
  `budget_setup.cancelled_at` on the active setup (NO method data deleted —
  fixed_bills/sinking_funds/zero-based/50-30-20/custom/mapping rows all stay),
  snapshot the method to `profiles.last_active_method`, soft-pause the active
  coach connection (`coach_connections.inactive_at`, NOT removed), queue a
  `client_cancelled` email to the coach and a `household_owner_cancelled`
  email to each household member, and write a hash-chained
  `subscription.cancelled` audit row. Coach branch additionally runs
  `endCoachClientRelationships` (connections → removed, pending invitations →
  revoked, client notification emails queued).
- **Reactivation (Gap 5).** When a consumer subscription transitions back to
  `active`/`trialing` from a locally-`cancelled` row (typically a fresh
  `subscription.created` after checkout), the upsert handler runs
  `applyReactivationLifecycle`: within 12 months
  (`RESTORE_WINDOW_DAYS = 365`) it clears `cancelled_at` (pure un-cancel — no
  data migration, no re-onboarding); past 12 months it archives the stale
  setup with `archived_reason = 'expired'` and clears `last_active_method`,
  so the user starts fresh at the method picker. Either way it bumps
  `profiles.reactivated_at` / `reactivation_count` (drives the 24h dashboard
  welcome-back banner + Plaid-reconnect prompt), clears
  `coach_connections.inactive_at` (queuing `client_reactivated` to the
  coach), queues `household_access_restored` to household members, writes a
  `subscription.reactivated` audit row, and fires the
  `subscription_reactivated` analytics event.
- `payment_succeeded` (`transaction.completed`) → bump `current_period_ends_at`;
  send renewed email when `isRenewalCycle` (Paddle `origin ===
  "subscription_recurring"`).
- `payment_failed` (`transaction.payment_failed`) → set `past_due`; send
  payment-failed email; fire `notify(type: subscription_payment_failed)` (in-app
  bell + WebSocket + native push, deduped per invoice ref so retries don't
  re-alert; deep-links to `/app/settings/billing`).
- **`entitlement_lost_at` (migration 0103) is the Plaid-reaper backstop.** Every
  webhook writer that moves the consumer sub into a non-granting status
  (`cancelled`/`past_due`/`paused`) stamps it via `COALESCE(entitlement_lost_at,
  now)` — **set once**, so repeated dunning `subscription.updated` events don't
  reset the clock; recovery to `active`/`trialing` (and `applyReactivationLifecycle`)
  clears it to NULL. The daily entitlement reaper
  (`lib/billing/entitlement-reaper.ts`, `POST /api/jobs/reap-entitlements`) reads
  it to revoke Plaid Items per-status grace after the inline
  `subscription_deleted` revoke misses a state — full behavior in
  [plaid-integration.md](plaid-integration.md) §Entitlement reaper. Expired
  bootstrapped trials carry a NULL stamp (no webhook); their lapse derives from
  `trial_ends_at`.
- `trial_will_end` (canonical) → send trial-ending reminder. **Not emitted on
  Paddle** (no equivalent event) — present for the interface + a future
  provider.

### Checkout / portal
- Consumer: `/api/billing/checkout`, `/api/billing/portal`.
- Coach: `/api/coach/billing/checkout`, `/api/coach/billing/portal`; coach UI at
  `/coach/settings/billing`. Coach plan is selected at `/coach/onboarding`.
- Both go through `provider.createCheckout` / `createPortalSession`, which
  return a hosted URL the client redirects to.

### Paddle Retain (Paddle.js init for payment recovery)
- `PaddleScript` ([components/billing/PaddleScript.tsx](../components/billing/PaddleScript.tsx))
  calls `initializePaddle({ token: PADDLE_CLIENT_TOKEN, environment: PADDLE_ENV })`
  so Paddle Retain (dunning, term-optimization, in-app cancellation flows) can
  operate. No separate Retain script/key — a **live** client token authenticates
  Billing AND Retain; Retain features only load on LIVE accounts (sandbox init is
  a harmless no-op).
- Mounted on **(a) the public homepage** ([app/(main)/page.tsx](../app/(main)/page.tsx)) —
  standard init, no `pwCustomer` — so Retain emails can redirect back to a page
  that completes a payment action; and **(b) the authenticated `/app` portal**
  ([app/(app)/layout.tsx](../app/(app)/layout.tsx)) — which MUST pass
  `pwCustomer: { id }` where `id` is the viewer's Paddle **customer** id
  (`subscriptions.billing_customer_ref`, a `ctm_…` value — NOT our user id; other
  ids don't work with Retain) so in-app recovery/cancellation notifications target
  the right customer. Free-trial users have no customer ref yet → init omits
  `pwCustomer` (tolerated). The read is best-effort and never blocks the layout.
- **Gap:** the coach portal (`/coach`) does not yet mount `PaddleScript`; coach
  Retain (`coach_subscriptions.billing_customer_ref`) is a tracked follow-up.

### Plan switch (upgrade/downgrade) — in-place, NOT via the portal
- **Paddle's customer portal cannot switch plans — it only offers cancel.** So
  an already-subscribed customer/coach changes plan IN PLACE through a dedicated
  route, never the portal:
  - Consumer (monthly↔annual): `POST /api/billing/change-plan` →
    `changeConsumerPlan` ([lib/billing/consumer.ts](../lib/billing/consumer.ts)).
  - Coach (starter/growth/pro): `POST /api/coach/billing/change-plan` →
    `changeCoachPlan` ([lib/coach/billing.ts](../lib/coach/billing.ts)).
- Both call `provider.changePlan(subscriptionRef, newPriceRef)`, which GETs the
  subscription, swaps ONLY the plan item (keeps the seat add-on + quantity), and
  PATCHes — prorating immediately on an active sub, deferring to the next period
  on a trial. The route never writes the row: the resulting `subscription.updated`
  webhook writes the new plan/`client_limit` and re-syncs seat overage.
- **Stable error codes** (mobile + web depend on them — never rename):
  `no_active_subscription` (no live sub / no `billing_subscription_ref` — run
  checkout instead), `same_plan`, `price_missing`.
- Consumer UI: the `AnnualUpsellBanner` "Upgrade now" + the billing page's
  `ChangePlanButton` (both directions) call the route; the "submitted — updates
  shortly" + reload pattern accounts for webhook lag. Initial selection (no live
  sub) still uses checkout. Mobile mirror: `api.billing.changePlan` on
  `/app/settings/subscription`.

### In-app cancellation flow (consumer)
- **Pre-cancellation screen (Gap 5): `/app/settings/cancel`** — linked from the
  billing page, one screen, no dark patterns. States what's lost (Plaid
  connections removed; coach connection paused; partner loses access when the
  user owns a household) and what's kept (budget setup + transaction history,
  restorable for 12 months), then a single "Continue to cancel" action into
  `CancelSubscriptionFlow`. Users with nothing cancellable bounce back to
  billing.
- UI: `CancelSubscriptionFlow` (opened from `/app/settings/cancel`) — reason
  capture → pause offer → confirmation. Portal cancel still works but captures
  no reason.
- **Reason is stored BEFORE the processor call.** `POST /api/billing/cancel`
  validates `{ reason, details? }` (Zod, `lib/billing/cancellation.ts`), writes
  a hash-chained `subscription.cancel_requested` row to compound-audit via
  `recordCancellationReason` (THROWS on failure → 500, processor untouched),
  then calls `provider.scheduleCancelAtPeriodEnd`. Analytics:
  `subscription_cancel_requested` with the reason as metadata; the webhook's
  `subscription_cancelled` remains the terminal event.
- **The route never writes the `subscriptions` row** — webhook stays the only
  subscription writer. Access continues until period end; Plaid revocation
  happens in the `subscription_deleted` handler as before.
- **Pause offer:** `POST /api/billing/pause` (`{ months: 1|2|3 }`) calls
  `provider.pauseCollection(subscriptionRef, resumesAt)` and clears any
  scheduled cancel. Paddle has a native pause that takes `resume_at` directly
  (cleaner than Stripe's old `pause_collection` trick). The webhook maps
  Paddle's `paused` status to local status `paused` (gate suspends access; data
  and Plaid items untouched). The subscription auto-resumes at `resumes_at`;
  `POST /api/billing/resume` (billing page button — always reachable) calls
  `provider.resumeCollection` to clear it early.
- **Re-engagement emails (Gap 5):** daily `runWinbackCron`
  (`src/workers/cron/winback.ts`, 09:00 UTC dispatcher) emails paid-then-
  cancelled users at +1 day ("Your Compound setup is saved" — the retention
  hook, no guilt), +7 days (AI-personalized check-in: ONE positive observation
  generated from the cancelled setup's stored `method_data` only — Plaid is
  revoked, nothing fresh is fetched; falls back to generic copy on AI failure
  or when `profiles.ai_opt_out = 1`), and +30 days ("Still here if you need
  us" — final; the user leaves the sequence). Via EMAIL_QUEUE
  (`type: "winback"`, marketing → List-Unsubscribe). Dedup via
  `notification_log` `winback:<stage>:%`. Suppression: resubscribed users drop
  out (row no longer `cancelled`); unsubscribed users are excluded
  (`notification_preferences.product_updates_enabled = 0`); household-covered
  members and deletion-scheduled accounts are excluded. The +1/+7 day stages
  also send a native push to users with registered device tokens (Gap 12 —
  day 7 reuses the AI observation as the push body; day 30 is deliberately
  email-only; quiet-hours suppressed, not deferred).
- **Account deletion cancels the processor subscription immediately.** Distinct
  from in-app cancel (which schedules cancel-at-period-end and keeps the data):
  the account-deletion workflow's `cancel-billing` step (`cancelBillingForUser`
  → `provider.cancelImmediately`) cancels the consumer AND coach subscription at
  the processor BEFORE the D1 rows (and `billing_subscription_ref`) are wiped.
  Without it the processor keeps charging a deleted account and a re-signup
  stacks a second subscription (2026-06-17 double-bill incident). See
  [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
- **Resubscription restores everything within 12 months** — cancel never
  deletes data (only account deletion does); checkout from `/app/reactivate`
  or the billing page reactivates against the same user row and the webhook's
  reactivation lifecycle un-cancels the saved setup (see Webhook events
  above). Past 12 months the saved setup expires (`archived_reason =
  'expired'`) and the user re-onboards fresh.

### In-app cancellation flow (coach)
- UI: `CancelCoachPlanFlow` on `/coach/settings?tab=billing` — impact warning
  (active-client count + required acknowledgement checkbox) → reason → confirm.
- `POST /api/coach/billing/cancel` re-enforces the acknowledgement server-side
  (409 `acknowledge_required` with `activeClients` if missing), stores the
  reason (`coach.subscription.cancel_requested`, before the processor call),
  then schedules cancel-at-period-end via `provider.scheduleCancelAtPeriodEnd`.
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

- `lib/billing/provider.ts` — `BillingProvider` interface + canonical types
  (`CanonicalBillingEvent`, `CanonicalSubscriptionData`, `BillingPriceRefKey`,
  `SeatPaymentDeclinedError`); `lib/billing/index.ts` — `getBillingProvider()`
  resolver (Paddle-only; throws on a stale `BILLING_PROVIDER=stripe`)
- `lib/billing/providers/paddle.ts` — the sole provider implementation: outbound
  seam (resolvePriceRef/ensureCustomer/checkout/portal/changePlan/cancel/pause/
  resume/syncSeatQuantity) AND inbound `parseWebhook` (`Paddle-Signature` HMAC +
  event→canonical mapping, `classifyPaddlePrice`, `primaryPaddlePrice`,
  `pollSubscriptionChargeCompleted`)
- `lib/billing/consumer.ts` — `changeConsumerPlan` (in-place monthly↔annual switch)
- `app/api/webhooks/paddle/route.ts` — the only subscription writer; dispatches
  on `CanonicalBillingEvent`, processor-neutral
- `app/api/billing/{checkout,portal,change-plan,cancel,pause,resume}/route.ts` +
  `app/api/coach/billing/{checkout,portal,change-plan,cancel}/route.ts` —
  outbound routes, all via `getBillingProvider()`
- `schemas/domain/subscription.ts` — `gateForApp` + coach-bundle logic
- `lib/coach/plans.ts` — `COACH_PLANS` (single source of caps/prices)
- `lib/coach/billing.ts` — `COACH_PLAN_DISPLAY`; `lib/coach/limits.ts` —
  `clientLimitForPlan`
- `app/(main)/_home/pricing-constants.ts` — consumer display prices
- `lib/household.ts` — `MAX_HOUSEHOLD_MEMBERS` enforcement
- `middleware.ts` — invokes the gate

## Tests

- `__tests__/` subscription/gating + webhook idempotency suites (jest)
