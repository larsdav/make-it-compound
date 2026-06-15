# Subscriptions & Billing

## Purpose

Two parallel Stripe-billed surfaces gate access to the app: consumer
subscriptions (`subscriptions`, $12/mo or $120/yr) and coach subscriptions
(`coach_subscriptions`, $79/$159/$299/mo). A single gate function, `gateForApp`,
decides `/app/*` access from BOTH rows, honoring that coach plans bundle the
consumer app and that households share one subscription.

## Invariants

- **Outbound processor calls go through the billing-provider abstraction**
  (`lib/billing` → `getBillingProvider()`), never the Stripe SDK directly.
  `BillingProvider` (`lib/billing/provider.ts`) owns the outbound seam —
  checkout, portal, cancel-at-period-end, pause/resume, seat-overage quantity —
  with one implementation today (`lib/billing/providers/stripe.ts`, a thin
  adapter over `lib/stripe.ts`). This is the resilience boundary: a second
  processor (e.g. Paddle as a warm standby against a Stripe account freeze) is
  a new implementation behind the same interface, selected by the
  `BILLING_PROVIDER` env var (default `"stripe"`). New billing code MUST call
  the provider, not add a fresh `getStripe()` call site. **Inbound is still
  Stripe-direct:** the webhook (`/api/webhooks/stripe`) verifies + parses Stripe
  events via `lib/stripe.ts`; mapping provider events to the canonical
  `CanonicalSubscriptionEvent` shape is a deliberate phase-2 follow-up (a
  behavior-sensitive rewrite that needs its own change + tests).
- **Subscription writes come from exactly one source: the Stripe webhook**
  (`/api/webhooks/stripe`) using the service-role key. Client-supplied status is
  never trusted. `coach_subscriptions` and `client_invitations` are
  service-role-write-only at the RLS layer too.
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
- **Webhook idempotency.** Every Stripe event is deduped via
  `webhook_events.payload_hash = event.id`. Replays are no-ops.
- **Price IDs route to the correct table.** `subscriptionKindForPriceId()`
  classifies each event as consumer vs coach and writes the right table. A coach
  price never lands in `subscriptions` and vice-versa.
- **Prices/caps have a single source of truth.** Coach tiers + client caps are
  defined ONCE in `lib/coach/plans.ts` (`COACH_PLANS`). Consumer display prices
  live in `app/(main)/_home/pricing-constants.ts`. Stripe is the billing truth —
  displayed amounts MUST match the live Stripe price the env var points to.
- **The consumer trial is local, card-free, and `TRIAL_DAYS` = 34 days**
  (2026-06-12; was 7). `ensureSubscription` bootstraps a D1-only
  `free_trial`/`trialing` row at first auth (the one exception to
  webhook-only writes — there is no Stripe object behind it). Checkout NEVER
  passes `trial_period_days` (no second trial). Expiry is enforced by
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
- `webhook_events` (compound-audit) — idempotency ledger (`payload_hash`).
- Stripe price env vars: `STRIPE_MONTHLY_PRICE_ID`, `STRIPE_ANNUAL_PRICE_ID`,
  `STRIPE_COACH_STARTER_PRICE_ID`, `STRIPE_COACH_GROWTH_PRICE_ID`,
  `STRIPE_COACH_PRO_PRICE_ID`, `STRIPE_COACH_SEAT_PRICE_ID` (sponsored-seat
  add-on).

### Plans (2026-06-12 repricing — sponsored seats included)

| Plan | Price/mo | Connection cap | Sponsored seats included | Env var |
|---|---|---|---|---|
| Individual monthly | $12 | — | — | `STRIPE_MONTHLY_PRICE_ID` |
| Individual annual | $120/yr | — | — | `STRIPE_ANNUAL_PRICE_ID` |
| Coach Starter | $79 | 10 clients | 10 | `STRIPE_COACH_STARTER_PRICE_ID` |
| Coach Growth | $159 | 30 clients | 30 | `STRIPE_COACH_GROWTH_PRICE_ID` |
| Coach Pro | $299 | unlimited (100k index cap) | 50 | `STRIPE_COACH_PRO_PRICE_ID` |

Seats beyond the included allotment bill at `COACH_SEAT_OVERAGE_USD` ($10/seat/
mo, floor $4 — see the COGS note in `lib/coach/plans.ts`) as a quantity on the
`STRIPE_COACH_SEAT_PRICE_ID` price attached to the coach's subscription.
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
  `revoked` = coach choice; `lapsed` = coach subscription ended (the Stripe
  webhook's coach-deleted branch calls `lapseSponsorshipsForCoach`).
- **Within the included allotment, Stripe is never touched.** Only overage
  seats (active seats − `includedSponsoredSeats`) bill, as a quantity on the
  seat price (`syncSeatOverage`). Overage requires a real Stripe
  subscription — a locally-provisioned coach trial can sponsor only up to
  the allotment (`seat_billing_unavailable` beyond it). A failed Stripe sync
  on sponsor ROLLS BACK the seat (never cover a client we can't bill for);
  on revoke it's best-effort (failure costs the coach, never the client).
- **Overage is added to the EXISTING subscription — no checkout redirect.**
  `syncSeatOverage` mutates a quantity item on the coach's live subscription
  using the card already on file. A seat-count INCREASE applies the quantity
  with `create_prorations`; a DECREASE/removal credits the proration to the
  next invoice. The client-page sponsor control confirms before adding a
  billable seat (the panel's `confirming` step) and surfaces the no-redirect,
  charged-today mechanics in copy.
- **A sponsor-driven increase charges immediately AND verifies payment —
  ISOLATED from the main subscription's dunning.** `syncSeatOverage(coachId,
  { chargeNow: true })` invoices the prorated amount on a SEPARATE invoice
  (`auto_advance: false`), finalizes it, and calls `invoices.pay`, which
  throws on a declined card. On failure it VOIDS that invoice (so it never
  enters dunning) and reverts the Stripe quantity, then rethrows so
  `sponsorClient` rolls back the seat row — the seat is never granted unpaid.
  Using a separate, immediately-voided invoice (NOT `always_invoice` on the
  subscription item) is deliberate: an `always_invoice` failure rides the
  account's failed-payment policy and can cancel the WHOLE coach subscription
  (2026-06-15 incident). A card decline returns the stable code
  `seat_payment_failed` (402); other Stripe failures stay
  `seat_billing_unavailable`. Background/reconcile + revoke callers omit
  `chargeNow` (increases ride the next invoice, decreases credit it).
- **Every status change busts the client's gate cache**
  (`invalidateGateCache`); a coach-sub status flip also busts all sponsored
  clients' gates (`invalidateSponsoredClientGates`, called from the webhook
  upsert).
- **A multi-item Stripe subscription resolves its plan by price
  classification, not item order** (`primaryPriceId` skips the seat item).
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
seat_billing_unavailable | not_sponsored`. Analytics:
`coach_seat_sponsored/revoked/seats_lapsed`; audit:
`coach.seat_sponsored/seat_revoked/seats_lapsed`.

## Flows

### Stripe webhook events handled (`/api/webhooks/stripe`)
- `customer.subscription.created/updated` → upsert subscription row (correct
  table per price id). A set `pause_collection` maps to local status `paused`
  (consumer pause flow) even though Stripe keeps the status `active`.
- `customer.subscription.deleted` → mark cancelled **and** call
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
  `customer.subscription.created` after checkout), the upsert handler runs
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
- `invoice.payment_succeeded` → bump `current_period_ends_at`; send renewed email
  on `billing_reason=subscription_cycle`.
- `invoice.payment_failed` → set `past_due`; send payment-failed email; fire
  `notify(type: subscription_payment_failed)` (in-app bell + WebSocket + native
  push, deduped per invoice id so Stripe retries don't re-alert; deep-links to
  `/app/settings/billing`).
- **`entitlement_lost_at` (migration 0103) is the Plaid-reaper backstop.** Every
  webhook writer that moves the consumer sub into a non-granting status
  (`cancelled`/`past_due`/`paused`) stamps it via `COALESCE(entitlement_lost_at,
  now)` — **set once**, so repeated dunning `subscription.updated` events don't
  reset the clock; recovery to `active`/`trialing` (and `applyReactivationLifecycle`)
  clears it to NULL. The daily entitlement reaper
  (`lib/billing/entitlement-reaper.ts`, `POST /api/jobs/reap-entitlements`) reads
  it to revoke Plaid Items per-status grace after the inline
  `subscription.deleted` revoke misses a state — full behavior in
  [plaid-integration.md](plaid-integration.md) §Entitlement reaper. Expired
  bootstrapped trials carry a NULL stamp (no webhook); their lapse derives from
  `trial_ends_at`.
- `customer.subscription.trial_will_end` → send trial-ending reminder.

### Checkout / portal
- Consumer: `/api/stripe/checkout`, `/api/stripe/portal`.
- Coach: `/api/coach/stripe/checkout`, `/api/coach/stripe/portal`; coach UI at
  `/coach/settings/billing`. Coach plan is selected at `/coach/onboarding`.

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
- **Resubscription restores everything within 12 months** — cancel never
  deletes data (only account deletion does); checkout from `/app/reactivate`
  or the billing page reactivates against the same user row and the webhook's
  reactivation lifecycle un-cancels the saved setup (see Webhook events
  above). Past 12 months the saved setup expires (`archived_reason =
  'expired'`) and the user re-onboards fresh.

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

- `lib/billing/provider.ts` — `BillingProvider` interface + canonical types;
  `lib/billing/index.ts` — `getBillingProvider()` resolver (`BILLING_PROVIDER`
  env); `lib/billing/providers/stripe.ts` — the Stripe implementation (outbound
  seam: checkout/portal/cancel/pause/resume/seat-overage)
- `app/api/webhooks/stripe/route.ts` — the only subscription writer (inbound,
  still Stripe-direct)
- `lib/stripe.ts` — low-level Stripe SDK wrapper used by the Stripe provider +
  the webhook: `getStripe`, `subscriptionKindForPriceId`, `planForPriceId`,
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
