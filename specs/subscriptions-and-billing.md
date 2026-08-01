# Subscriptions & Billing

## Purpose

Two parallel Paddle-billed surfaces gate access to the app: consumer
subscriptions (`subscriptions`, Base $9.99/mo or $99/yr; Plus $16.99/mo or
$169/yr) and coach subscriptions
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
- **Platform-admin billing bypass (middleware.ts, 2026-07-06; mirrored in
  `/api/mobile/boot`, 2026-07-06).** The subscription gate itself never blocks
  the platform admin: `isFounderAdmin`/`isPlatformAdmin` (same two-signal check
  as the coach-gate bypass — `profiles.role='admin'` AND the verified session
  email matching `ADMIN_EMAIL`, fail-closed on any error/unset env)
  short-circuits the deny branch so a lapsed/cancelled personal `subscriptions`
  row never locks the admin out of `/app/*`. This exists so the single platform
  admin can cancel their own real Paddle subscription (stop future charges)
  without losing app access once `current_period_ends_at` passes. It is
  intentionally scoped to the one `ADMIN_EMAIL` account — there is no general
  comp/lifetime-access flag on `subscriptions`, and this bypass must never be
  widened to cover an arbitrary `role='admin'` row without the matching email.
  **Both surfaces must carry this bypass in lockstep:** `middleware.ts` gates
  the web `/app/*` routes; `app/api/mobile/boot/route.ts`'s own `gateForApp`
  call is the equivalent gate for the native app (mobile never touches
  middleware — `/api/*` is outside its matcher) and forces `gate: "allow"` for
  the founder before returning. The mobile route computes `gate`/`gateReason`
  independently of `resolvePlanTier`'s Plus-tier bypass below — a Plus-tier fix
  alone does NOT unblock the app gate, both must be patched together (the
  2026-07-06 bug: mobile boot picked up the tier bypass but not the gate
  bypass, so the admin's own cancelled Paddle sub still walled the app with a
  "Your Subscription Needs Attention" Paywall while web was unaffected).
  **Fourth site — churn teardown (`isEntitledToApp`, 2026-07-07):** the three
  sites above keep the founder's ACCESS open, but the churn-TEARDOWN deciders
  route through `isEntitledToApp` (`lib/billing/entitlement.ts`) — the
  `subscription_deleted` webhook's bundled-access guard, the daily entitlement
  reaper, and the cost-alerts orphan detector. Until 2026-07-07 that check had
  NO founder override, so on 2026-07-06 the founder's own cancelled personal
  sub tore down their account for real: the inline webhook revoke called Plaid
  `/item/remove` on all four of their live bank Items (tokens irrecoverably
  dead — banks had to be re-linked) and ran the cancellation lifecycle.
  `isEntitledToApp` now ends with an `isPlatformAdminById` short-circuit (same
  two-signal check; runs only when the gate would otherwise deny; fails CLOSED
  on error/unset `ADMIN_EMAIL`), which covers all three teardown callers at
  the single seam. On the consumer worker (cost-alerts) `ADMIN_EMAIL` may be
  absent from `process.env`; there the override degrades to a false negative
  in the detect-only `plaid_orphaned_items` list (admin-confirmed before any
  revoke) — never an automatic revocation.
- **Fifth+sixth sites — coach-invite gating + white-label branding (2026-07-09).**
  The four sites above only cover consumer `/app/*` access and Plus-tier
  features; they do NOT touch the separate `coach_subscriptions` gate that
  blocks coach-only actions (`enforceClientLimit`, `saveBranding`). Until
  2026-07-09 neither had a founder bypass, even though `app/(coach)/layout.tsx`
  already bypassed both `coach_profiles` approval and `coach_subscriptions`
  status for `role='admin'` at the PAGE level — so the founder could load
  `/coach/invite` but every invite-send 403'd with `no_active_coach_subscription`
  once their own coach plan was cancelled. Same invariant, same
  `isPlatformAdminById`/`isPlatformAdmin` helper, same fail-closed-on-error
  rule. Full detail: [coach-platform.md](coach-platform.md) §Invariants
  ("Founder admin bypass for coach-invite gating").
- **Coach plans bundle the consumer app.** An `active`/`trialing`
  `coach_subscriptions` row grants `/app/*` regardless of consumer-sub state.
  Coach trial expiry is honored the same way as a consumer trial. Marketing must
  say "Includes your own Compound subscription."
- **A coach's coach plan supersedes their own personal consumer sub.** Because
  the coach plan bundles the app, a coach who ALSO holds a personal
  `subscriptions` row would be billed twice. When a coach sub reaches PAID
  `active` (the transition into `active` — fresh activation OR trial/`past_due` →
  `active`, NOT a renewal of an already-active sub, and NOT while merely
  `trialing`), the webhook (`upsertCoachSubscription` →
  `supersedeConsumerSubForCoach`) auto-cancels the coach's own consumer sub and
  refunds its unused prorated remainder: `provider.refundProratedRemainder(ref)`
  (partial refund of the current period, prorated by days-remaining ÷
  days-in-period, via Paddle `POST /adjustments`) THEN
  `provider.cancelImmediately(ref)`. Refund runs first (needs the sub still live
  + its charge); a refund failure is logged but the cancel still proceeds
  (recorded as `refundedCents=0`). A still-`trialing` personal sub has no charge,
  so the refund no-ops and only the redundant trial is cancelled. **The cancel is
  guarded SEPARATELY from the refund (2026-07-01, BILL-1).** If the refund
  succeeds and `cancelImmediately` then throws, the notify/email/audit below
  still fire — a partial failure must never silently lose the coach's
  notification, no audit trail, and no retry (the webhook still returns 200 and
  the event is marked processed either way). On a cancel failure: `success:
  cancelSucceeded` (false) is recorded on the audit row with metadata
  `{refundedCents, cancelSucceeded}`; the notification uses a distinct dedupeId
  (`sub-supersede-cancel-failed-<ref>`, vs `sub-superseded-<ref>` on success) so
  a later successful re-run still notifies rather than being swallowed by the
  failure notice; the copy states truthfully that the personal sub couldn't be
  auto-cancelled (never claims it was); and a `supersede_cancel_failed` error
  log with a stable Sentry fingerprint (`["billing", "supersede_cancel_failed"]`)
  flags it for manual reconciliation (money may have moved while the sub is
  still live at Paddle). The queued `subscription_superseded` email carries
  `cancelSucceeded` so `src/workers/queue-consumer.ts` can render the matching
  template variant. The resulting
  Paddle `subscription.canceled` webhook (when the cancel succeeds) is what marks
  the `subscriptions` row cancelled — the supersede path NEVER hand-edits that
  row (webhook stays the single writer). **That resulting cancel webhook runs
  the `subscription_deleted` bundled-access guard (2026-07-07):** because the
  coach's active coach bundle still entitles them, the handler marks the row
  cancelled but SKIPS the churn side effects — no `revokeAllUserPlaidItems`
  (the coach's banks stay connected), no `applyCancellationLifecycle` (their
  budget is NOT stamped cancelled, household members are NOT emailed
  `household_owner_cancelled`), and no generic `subscription_cancelled` email
  (the supersede's own `subscription_superseded` notice is the truthful one).
  Best-effort + idempotent: every
  processor step is idempotent so a webhook retry is safe (the refund no-ops on
  Paddle's already-adjusted / amount-over-remaining / invalid-status codes); a
  failure never fails the webhook. The coach gets an in-app
  `subscription_superseded` notification + a queued email, and a
  `subscription.superseded_by_coach_plan` audit row is written. **Live Paddle
  refunds are created `pending_approval` (async — Paddle reviews them; sandbox
  auto-approves), so the money is not back at webhook time** — user copy states
  the refund is "on its way", never that it's completed. If Paddle later REJECTS
  the refund, the `adjustment.updated` webhook maps to `refund_rejected` → a
  passive `paddle_refund_rejected` Sentry alert for manual handling (we do NOT
  reconcile refund approval status — v1 non-goal; the sub is cancelled either
  way and the coach keeps access via the coach bundle). (No backfill for coaches
  who already hold both — handled manually in Paddle; going-forward only.)
- **Webhook idempotency is status-aware (2026-07-01).** Every event is deduped
  via `webhook_events.payload_hash = event.id` (the Paddle event id), scoped by
  `source = provider.id` (`"paddle"`). A duplicate delivery's fate depends on
  the PRIOR row's status: `processed`/`processing` short-circuit as a true
  no-op replay (200, `duplicate:true`). `failed` (the handler threw last time)
  or `received` (a prior attempt died before reaching processed/failed) instead
  RE-RUN the handler against the EXISTING `webhook_events` row — handlers are
  idempotent by contract (upsert by customer/subscription ref), so a re-run is
  safe, and losing the event by treating it as a permanent duplicate is not.
  `dead_letter` (an operator explicitly gave up on the event) is acked (200) so
  Paddle stops retrying, but raises a distinct Sentry alert
  (`webhook_event_dead_letter_retry`) rather than silently reprocessing
  forever.
- **Price IDs route to the correct table.** The provider's inbound
  `classifyPaddlePrice()` (the reverse of `resolvePriceRef`) classifies each
  event's plan price as consumer vs coach and the handler writes the right
  table. A coach price never lands in `subscriptions` and vice-versa. On a
  multi-item subscription the seat add-on price classifies as `unknown` so
  `primaryPaddlePrice()` skips it and the PLAN item is the one classified.
  **A subscription whose PLAN price classifies as `unknown` (its price id
  matches no configured `PADDLE_*_PRICE_ID` — env unset/rotated) is DROPPED,
  never guessed (2026-07-07):** both `subscription_upsert` and
  `subscription_deleted` ack the event (200) with no DB write and raise an
  `unclassified_subscription_price` error log (stable Sentry fingerprint
  `["billing", "unclassified_subscription_price"]`). Previously an unknown
  upsert fell through to the consumer branch (misfiling a coach sub as a
  consumer row with plan defaulted to `monthly`, tier `base`), and an unknown
  delete could cancel the SAME customer's personal consumer row via the
  customer-ref fallback. Once the env is fixed, Paddle's next event for the
  sub (or a manual replay of the acked event) writes it correctly.
- **Prices/caps have a single source of truth.** Coach tiers + client caps are
  defined ONCE in `lib/coach/plans.ts` (`COACH_PLANS`). Consumer display prices
  live in `app/(main)/_home/pricing-constants.ts`. The active provider is the
  billing truth — displayed amounts MUST match the live Paddle price the
  `PADDLE_*_PRICE_ID` env var points to.
- **The consumer trial is a 14-day CARD-FREE, locally-tracked trial**
  (restored 2026-07-07; it was card-required + Paddle-managed
  2026-06-24→2026-07-07; length was 34 since 2026-06-12, 7 before).
  `ensureUserBootstrap` → `ensureSubscription` (lib/subscription.ts) creates
  the row on first login (web `completePostAuth`) AND first boot (mobile
  `/api/mobile/boot` — same shared helper, no parity drift): plan
  `free_trial`, status `trialing`, `trial_ends_at = now + TRIAL_DAYS`, NO
  billing refs. `trial_started` fires on creation
  (`surface: local_bootstrap`). Idempotent — an existing row of ANY status is
  never touched, so cancelled/expired users can't re-trial; creation busts
  the gate cache.
  - **Paddle Prices carry NO trial** — checkout charges immediately and the
    webhook's `ON CONFLICT(user_id)` upsert overwrites the local trial row;
    the webhook remains the single writer of every PAID state (the local
    bootstrap only ever creates the pre-checkout trial row).
  - **Expiry is enforced by `gateForApp`** (authoritative, request-time:
    `trialing` + past `trial_ends_at` → deny `trial_expired` →
    `/app/settings/billing`), and the day-7 trial-email cron flips the
    expired row to `cancelled` (guarded `billing_subscription_ref IS NULL`,
    so it never touches Paddle-owned rows) — which also hands the user to
    the winback sequence.
  - **Gate order (2026-06-24, retained).** The web middleware runs its
    sub-gate AHEAD of the onboarding redirect (and on `/app/onboarding`,
    which is not always-allowed); the mobile `(app)/_layout` runs the
    Paywall before the onboarding redirect. A brand-new user passes the gate
    (bootstrap created their trial before the gate is computed), so this
    only routes expired-trial / missing-row users to billing. The mobile
    Paywall stays store-safe text-only (no checkout link); its
    `trial_expired` branch shows "trial ended — choose a plan on the web"
    copy.
  - **Correlation anchor: `profiles.billing_customer_ref`** (migration 0108).
    Paddle does NOT reliably copy a checkout's transaction `custom_data` onto the
    subscription, so the checkout stamps the customer ref on PROFILES (always
    exists, since the subscriptions row doesn't yet); the webhook correlates
    `existing subscriptions ref → profiles ref → custom_data` in that order.
  - **`trial_ends_at` comes from Paddle** — the webhook reads it from the
    trialing subscription's `current_billing_period.ends_at`. The trial-email
    cadence + renewal reminder are END-anchored, so they track it automatically.
    The day-7 trial-emails status flip is now VESTIGIAL (it only ever touched
    local `billing_subscription_ref IS NULL` rows, which no longer exist; Paddle
    owns status). **Daily reconciliation backstop (2026-07-08,
    `sweepExpiredCardFreeTrials` in `src/workers/cron/trial-emails.ts`):** any
    remaining LOCAL card-free trial (`billing_subscription_ref IS NULL`) that is
    past `trial_ends_at` and not household-covered is idempotently flipped
    `trialing → cancelled` every day, independent of the one-shot day-7 email
    path — so a row the email flip missed (transient D1 error, cron gap, or a
    household coverage that later lapsed) self-heals within a day instead of
    receiving engagement mail/pushes indefinitely. Household coverage is
    re-evaluated each run; the sweep never touches Paddle-backed rows. Both the
    day-7 flip and the sweep stamp `entitlement_lost_at = trial_ends_at` on the
    flip (2026-07-22) so the entitlement reaper can see the row — see §Data
    model / entitlement_lost_at below.
  - **14 days is a deliberate cost lever** — every trial day bills Plaid per
    connected account, so a shorter trial halves that vs 34 and adds urgency;
    the card-required auto-convert covers the "hasn't seen a full money cycle"
    risk. Canonical constant `schemas/domain/subscription.ts:TRIAL_DAYS`;
    marketing re-exports via `pricing-constants.ts`; copy interpolates it.
    The Paddle Price's trial period must be configured to match TRIAL_DAYS.

## Data model

- `subscriptions` — one row per user; consumer billing. Columns include
  `plan` (billing cycle), `plan_tier` (migration 0107 — feature tier
  'base'|'plus', see §Plan tiers), `status`, `current_period_ends_at`,
  `cancel_at_period_end` (migration 0072), `entitlement_lost_at` (migration
  0103 — set-once non-granting-since stamp the Plaid reaper times revocation
  from), `comp_reason`/`comp_granted_by`/`comp_granted_at` (migration 0148 —
  complimentary grant, see §Comp grants). Read on every `/app/*` request.
- `coach_subscriptions` — parallel B2B billing, keyed by the same user id.
  `covers_client_subscriptions` (default 0) exists but is currently **unread**
  (planned Pro perk — see below).
- `webhook_events` (compound-audit) — idempotency ledger (`payload_hash` =
  event id, `source` = `"paddle"`).
- Paddle price env vars: `PADDLE_MONTHLY_PRICE_ID`, `PADDLE_ANNUAL_PRICE_ID`,
  `PADDLE_PLUS_MONTHLY_PRICE_ID`, `PADDLE_PLUS_ANNUAL_PRICE_ID` (Compound Plus —
  optional, post-launch), `PADDLE_COACH_STARTER_PRICE_ID`,
  `PADDLE_COACH_GROWTH_PRICE_ID`, `PADDLE_COACH_PRO_PRICE_ID`,
  `PADDLE_COACH_SEAT_PRICE_ID` (sponsored-seat add-on). Resolved outbound via
  `provider.resolvePriceRef(key)` and inbound via `classifyPaddlePrice` —
  feature code never reads these directly.

### Plan tiers (Compound Plus — Phase 1 landed 2026-06-24)

- **`plan_tier` ('base'|'plus') is ORTHOGONAL to `plan` (billing cycle).** A
  subscription is e.g. "annual + plus" or "monthly + base". Tier got its own
  column (migration 0107) rather than new `plan` enum values to avoid a
  combinatorial mess and to keep the monthly↔annual switch logic untouched.
- **Tier is derived from the checkout's price id, by the single classifier.**
  `classifyPaddlePrice` ([lib/billing/providers/paddle.ts](../lib/billing/providers/paddle.ts))
  maps a Plus price id → `{ productKind:'consumer', tier:'plus' }`; everything
  else is `'base'`. It flows through `CanonicalSubscriptionData.tier` to the
  webhook, which stamps `plan_tier` on the upsert — so a base↔Plus
  upgrade/downgrade restamps it exactly like `plan`. The webhook remains the
  SINGLE writer. An empty/unset `PADDLE_PLUS_*` env never matches a real price
  id (the placeholder state before Plus launches), so tier safely stays 'base'.
- **Tier is NOT part of the app-access gate.** `gateForApp` stays a pure
  boolean entitlement decision — do NOT thread tier through it (bundled-access
  users — coach/household/sponsored — have no consumer plan row, so tier
  semantics there are undefined at the gate). The separate resolver
  `resolvePlanTier` ([lib/billing/tier.ts](../lib/billing/tier.ts)) is what
  Plus-only feature gates call (advanced investments + holdings sync, AI Ask,
  tax CSV export, automatic home valuation — Phase 3, the per-feature gates). It
  is the orthogonal SECOND axis on top of access, never a re-implementation of
  the gate. Stable error code for a base user hitting a Plus surface:
  `plus_required` (`PLUS_REQUIRED_CODE`) — part of the mobile contract.
- **Resolution rules (2026-06-24):** an own access-GRANTING (active/trialing)
  Plus sub → 'plus'; else a HOUSEHOLD MEMBER inherits the OWNER's tier (a Plus
  owner's partner gets Plus — "partner included"); else 'base'. A non-granting
  Plus sub (cancelled/past_due) does NOT confer Plus. Coach-bundled / sponsored
  users are 'base' unless they buy Plus themselves.
- **Platform-admin tier override (2026-07-06).** The single `ADMIN_EMAIL`
  founder account always resolves to `'plus'` in `resolvePlanTier`, regardless of
  billing — the founder needs every Plus-gated feature even when their own
  consumer sub is cancelled/absent (they run on the middleware app-access bypass,
  not a paid row). The check (`isPlatformAdminById`) is the same single-account
  two-signal invariant as that bypass (`profiles.role='admin'` AND the row's email
  matching `ADMIN_EMAIL`), taken ONLY when the billing tier would otherwise be
  `'base'` (paid Plus users never pay for it) and fails closed to `'base'` on any
  error. Scoped to the one admin account — never widen it.
- **Read-time is cache-first, zero extra D1.** `plan_tier` is carried on the
  middleware-warmed gate KV cache (`GateRow`, on both the own `sub` and the
  `householdOwnerSub`), so `resolvePlanTier` is a single KV read on an
  authenticated request; cold path (cron / cache miss) reads D1. Tier changes
  ride the existing gate-cache invalidation (the webhook busts the key on every
  consumer write), so no new bust hook is needed.
- **DEFAULT 'base'; existing users grandfathered to 'plus'.** New rows insert
  base unless a Plus checkout stamps them. Migration 0107 one-time UPDATEs every
  pre-existing subscriber to 'plus' (goodwill — they predate the split). The Zod
  record + `Subscription` interface default tier to 'base' so a pre-0107 read or
  a column-omitting caller parses safely. **Backfill scope, for the record
  (2026-07-08):** 0107's UPDATE was UNCONDITIONAL — every row regardless of
  status (not just active/trialing) — so migration 0109 (which targeted
  `plan_tier IS NULL` rows) is a documented no-op kept for history; its comment
  was rewritten to say so. There are no NULL `plan_tier` rows.
- **Buying Plus (outbound).** `POST /api/billing/checkout` accepts an optional
  `tier: 'plus'`; `resolvePriceRef({kind:'consumer', plan, tier})` →
  `PADDLE_PLUS_*_PRICE_ID`. An empty placeholder env resolves to null →
  `billing_unconfigured`, so a pre-launch Plus button can't create a broken
  checkout. The webhook then derives `plan_tier` from the price id as above.
- **Plus-gated features (Phase 3, 2026-06-24).** Each Plus surface enforces
  server-side via `isPlusTier` → 402 `plus_required` (the gate is never
  client-trustable). The set:
  - **AI Ask** (`/api/ask` + the `/app/ask` page wall).
  - **AI receipt scanning (2026-07-15)** — receipt/document CAPTURE stays free
    on every tier (attachments store, preview, export, and the tax-receipts
    rows exist regardless); the model extraction is Plus. Upload routes insert
    non-Plus rows with a NULL extraction status (= "never scanned", same as a
    pre-0138 row) and skip the dispatch; `POST /api/attachments/[id]/extract`
    402s `plus_required`. An upgrade makes existing uploads scannable with no
    backfill. Gate = `isPlusTier(uploaderId)` (household- and admin-aware).
    Inbox auto-match suggestions key off the extracted total, so base-tier
    inbox receipts store + match manually but never auto-suggest.
  - **Investment analysis + live holdings** (`/api/funds/holdings` + the
    `/app/retirement` page) AND the Plaid **holdings sync itself**
    (`syncInvestmentHoldings` no-ops for a base owner — saves the ~$0.18/acct/mo
    Plaid Investments cost). A base user keeps the investment account + balance
    and can add holdings MANUALLY; live positions/allocation/projections are
    Plus. Manual investment accounts (the quick-add tiles) are free by design.
  - **Tax-prep CSV export** (`/api/tax-summary/export` — the summary VIEW stays
    free; the export card on `/app/taxes` renders `<UpgradeToPlus>` for base
    instead of letting the Download CSV link hit the 402).
  - **Automatic home valuation (AVM)** — every provider-cost path is gated:
    `previewHomeValue` / `addHomeWithValue` / `linkHomeValue` / `refreshHomeValue`
    Server Actions, `/api/home-value/estimate`, `/api/accounts/[id]/home-value`
    POST, and `/api/accounts/[id]/home-value/sync`, plus the monthly
    `runHomeValueRefresh` cron (skips non-Plus owners → `skippedNonPlus`). Base
    users still add a property + a MANUAL value for free; the auto-track
    affordances (`HomeValuePanel`, `AddHomeForm`) show a "Plus"-badged paywall.
    Toggle/detach (no provider cost) stay ungated.
  - **Bank-powered recurring/bill-stream detection (2026-07-10)** — the Plaid
    Recurring Transactions product (~$0.15/account/mo on top of the $0.30
    base, a ~50% surcharge) is double-gated. The sync
    (`syncRecurringStreams`, `lib/plaid/recurring.ts`) no-ops for a base-tier
    item owner (no Plaid call, no billing — same pattern as holdings sync
    above), AND the read-side merge (`loadPlaidStreams`, `lib/recurring.ts`)
    also excludes a base-tier user's streams, so a Plus→Base downgrade can't
    leave a stale "exact" next-charge date or "possibly cancelled" signal
    looking current. Base users keep the (production-grade) heuristic
    bill/subscription detector on the same bills/subscriptions/forecast
    surfaces — just without Plaid-verified dates and cross-bank stream
    corroboration. The manual trigger `/api/plaid/recurring/sync` 402s
    `plus_required` for a base caller before attempting any work. Full detail:
    [plaid-integration.md](plaid-integration.md) §Recurring streams.
  - **HSA vault + FIRE plan (2026-07-21)** — `/app/hsa`, `/app/plan`, and the
    whole `app/api/hsa/*` + `app/api/planning/*` REST surface are Plus END TO
    END (no free capture leg — the tax-export precedent, unlike receipt
    capture). Tripwire test `__tests__/security/plus-gate-hsa-planning.test.ts`
    fails on any new ungated route in those dirs. The account `tax_treatment`
    picker itself is free (it's just an account attribute). Full behavioral
    contract: [financial-planning.md](financial-planning.md).

  Web base users see `<UpgradeToPlus>` (gold = premium); the CTA starts a Plus
  checkout. A gated affordance must NEVER be a plain link/navigation to the 402
  route — show the in-app paywall (and a "Plus" badge where the surface stays
  visible). Mobile gets the resolved tier on `/api/mobile/boot` (`planTier`,
  top-level + optional) and the `plus_required` copy in `messageForError`.
- **Base→Plus upsell EMAIL (2026-07-09).** The in-app paywalls above are
  complemented by ONE once-ever email (`plus-upsell.ts`, weekly Tuesday scan
  in the consumer worker's 09:00 dispatcher) to base-tier subscribers already
  doing a Plus feature's job by hand — manual `account_holdings` rows (Plus =
  live Plaid holdings sync) or a manually-valued property account (Plus =
  automatic AVM). Strongest signal present picks the angle; household members
  inheriting an owner's Plus are excluded; pricing derives from
  `pricing-constants`; CTA `/app/settings/billing`. Full selection contract:
  [background-jobs-and-workers.md](background-jobs-and-workers.md)
  (`plus-upsell.ts` bullet).
- **Monthly report PDF is BASE, not Plus (2026-06-24).** `/api/reports/monthly/
  [month]/pdf` is open to all users — the analytics page's client-side jsPDF
  "Download PDF report" was already free, so gating only the server route was
  inconsistent. `ReportsList`'s Download PDF link works for everyone. (The
  analytics page's own generator was deleted 2026-07-10 — `MonthlyReportButton`
  is now a plain link to `/app/reports`, which was already the free surface
  this bullet is about.)
- **DEFERRED (boundary is a product decision):** forecast (basic-free vs
  long-range-Plus) and analytics (current-month-free vs lens/Sankey-Plus) splits
  are not yet gated — gate them once the exact free/Plus line is set, and keep
  them FREE until then.

### Plans (2026-06-12 repricing — sponsored seats included)

| Plan | Price/mo | Connection cap | Sponsored seats included | Env var |
|---|---|---|---|---|
| Individual Base monthly | $9.99 | — | — | `PADDLE_MONTHLY_PRICE_ID` |
| Individual Base annual | $99/yr | — | — | `PADDLE_ANNUAL_PRICE_ID` |
| Individual Plus monthly | $16.99 | — | — | `PADDLE_PLUS_MONTHLY_PRICE_ID` |
| Individual Plus annual | $169/yr | — | — | `PADDLE_PLUS_ANNUAL_PRICE_ID` |
| Coach Starter | $79 | 10 clients | 10 | `PADDLE_COACH_STARTER_PRICE_ID` |
| Coach Growth | $159 | 30 clients | 30 | `PADDLE_COACH_GROWTH_PRICE_ID` |
| Coach Pro | $299 | unlimited (100k index cap) | 50 | `PADDLE_COACH_PRO_PRICE_ID` |

Seats beyond the included allotment bill at `COACH_SEAT_OVERAGE_USD` ($10/seat/
mo, floor $4 — see the COGS note in `lib/coach/plans.ts`) as a quantity on the
`PADDLE_COACH_SEAT_PRICE_ID` price attached to the coach's subscription.
(No legacy-price grandfathering: there were no paying coaches at the
2026-06-12 repricing.)

**Consumer repricing + Plus pricing (2026-06-24).** Base dropped from
$12/mo·$120/yr to **$9.99/mo·$99/yr**; Plus launched at **$16.99/mo·$169/yr**
(both cycles ≈17% off annual). Display amounts have a single source of truth in
[app/(main)/_home/pricing-constants.ts](../app/(main)/_home/pricing-constants.ts)
(`PRICE_MONTHLY_USD`/`PRICE_ANNUAL_USD` + `PRICE_PLUS_MONTHLY_USD`/
`PRICE_PLUS_ANNUAL_USD`) and MUST match the Paddle products behind the four
`PADDLE_*_PRICE_ID` env vars. Surfaces that render the two tiers: the marketing
**`/pricing`** page (Base vs Plus two-card grid, feature split mirrors the
server gate) and the in-app subscribe wall **`/app/settings/billing`**
(`CheckoutButtons` offers Base AND Plus × monthly/annual — the only place a
user can subscribe to Plus directly; the `UpgradeToPlus` paywall is the in-app
upgrade path for a base user hitting a Plus feature). Other consumer-price mentions
(home, `/for-coaches`, `/contact`, coach `/c/[slug]`) import the constants or
were swept to $9.99.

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
  **Coach ACCOUNT deletion (2026-07-01, audit LIFE-3):** the FK cascade would
  physically delete the coach's seat rows and strand covered clients with no
  grace — so `deleteUserD1Rows` captures the active seats into the deletion
  tombstone, lapses them pre-wipe (`status='lapsed'` + `ended_at`, per-client
  gate bust, audited `coach.seats_lapsed` `reason:"account_deletion"`), and
  after the cascade re-creates one `lapsed` grace-marker row per covered
  client with the ORIGINAL seat id + `started_at`, anchored
  `coach_id = client_user_id` (the only FK-satisfiable parent left;
  `INSERT OR IGNORE … WHERE EXISTS(profiles)` keeps retries convergent).
  Clients keep the full 14-day grace + `/app/sponsorship-ended` routing.
  **Sponsored CLIENT deletion (2026-07-01 follow-up):** deleting a sponsored
  client cascades their seat row away, so `deleteUserD1Rows` captures the
  sponsoring coach ids pre-wipe and calls `syncSeatOverage(coachId)` for each
  after the cascade — the coach's overage quantity drops immediately instead
  of only reconciling on the next sponsor/revoke event. Best-effort (same
  stance as revoke: a processor failure costs the coach a cycle, never blocks
  the deletion).
  Detail: [specs/data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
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

### Comp grants (2026-07-24, migration 0148)

A **comp** is a complimentary account: full `/app/*` access + Compound Plus,
no Paddle subscription, lifetime until revoked. Single implementation:
[lib/billing/comp.ts](../lib/billing/comp.ts).

This is the **only sanctioned non-webhook write to `subscriptions`**, and it
exists because the alternative was happening anyway — two prod accounts (the
app-store review tester 2026-07-07, a founder household member 2026-07-24)
were comped by hand-editing the row to `legacy_free`/`active`/`plus` with
NULL refs. That shape works, but it is indistinguishable from a real
customer, unaudited, and reads as a contract violation to anyone enforcing
"the webhook is the sole writer".

**Invariants:**
- **`comp_reason IS NOT NULL` is the flag.** Never infer comp from
  `plan = 'legacy_free'` alone — that value predates comping and can mean a
  genuinely grandfathered plan. Predicate: `isCompRow`.
- **The row shape is otherwise a NORMAL granting subscription**
  (`legacy_free`/`active`/`plus`, both billing refs NULL). This is deliberate:
  every gate, tier, cron, and reaper path keeps working with no comp-specific
  branch. Comp is a REPORTING distinction, not a gating one.
- **Comp is always Plus.** There is no `comp_tier` column — `plan_tier`
  carries it and `grantComp` pins `'plus'`. A base-tier comp would be a
  product decision, not a parameter.
- **Comp is lifetime until revoked.** Deliberately no expiry column: one that
  nothing sweeps reads as enforced when it isn't. Adding time-boxing means
  adding the column AND a sweep (the daily entitlement reaper) in one change.
- **Both refs are NULLed on grant.** That is what makes the comp row
  permanently uncorrelatable by the Paddle webhook, whose every lookup keys
  off `billing_customer_ref` / `billing_subscription_ref`.
- **`grantComp` refuses a live Paddle subscription**
  (`billing_subscription_ref` set on a non-cancelled row) → `has_paid_subscription`.
  Cancel in Paddle first and let the webhook land. A CANCELLED row with stale
  refs is fine to take over.
- **`revokeComp` refuses a non-comp row** → `not_comped`. It can never cancel
  a real customer.
- **Revoke is access-only.** It does NOT run `applyCancellationLifecycle` (no
  budget_setup stamp, no churn/winback email) — a comp ending is an internal
  accounting change, not customer churn.
- **The webhook CLEARS comp columns** when a real subscription lands on the
  row: a comped user who later checks out is a genuine customer, and a
  lingering `comp_reason` would keep them out of revenue metrics. The webhook
  only ever clears, never grants.
- **Comping a household OWNER covers the whole household** through the
  existing household bundle — prefer it to comping members one by one.
- **Reporting excludes comp.** Trial-conversion counters filter
  `comp_reason IS NULL`; comp is surfaced as its own `compAccounts` metric and
  its own badge on `/admin/subscriptions`. MRR was never at risk (`mrrUsd`
  counts only plan `monthly`/`annual`).

Admin surface: `adminSetComp` in
[app/(admin)/admin/users/actions.ts](<../app/(admin)/admin/users/actions.ts>)
+ the `Comp` column on `/admin/users`. Web-only by design — the admin panel is
an existing documented mobile non-goal, and comp is invisible to the app
clients beyond the plan label they already render for `legacy_free`.
**Stable codes** (`COMP_ERROR_CODES`): `has_paid_subscription | not_comped |
no_profile | reason_required`. Audit:
`admin.comp.grant` / `admin.comp.revoke` (both outcomes, including refusals).

## Flows

### Webhook events handled (`/api/webhooks/paddle`)

The provider's `parseWebhook` maps raw Paddle events to canonical kinds the
handler dispatches on: `subscription.created/updated` → `subscription_upsert`,
`subscription.canceled` → `subscription_deleted`, `transaction.completed` →
`payment_succeeded` (`isRenewalCycle` from `origin === "subscription_recurring"`),
`transaction.payment_failed` → `payment_failed`, `adjustment.updated` with
`action==="refund"` + a `rejected`/`reversed` status → `refund_rejected` (a
passive `paddle_refund_rejected` error-log → Sentry Issue; NO state change — see
the supersede invariant), anything else → `unhandled`.
Paddle has **no `trial_will_end` equivalent** (trials lapse via a
`subscription.updated`), so the canonical `trial_will_end` event exists but
Paddle never emits it — the trial-ending reminder email does not fire on Paddle.

- `subscription_upsert` → upsert subscription row (correct table per the plan
  price's classification). Paddle's native `paused` status maps straight to
  local status `paused` (consumer pause flow). The `payment_succeeded` handler
  deliberately **excludes `trialing` rows** — Paddle fires
  `transaction.completed` for the $0 trial setup, which must NOT activate a
  trial (the `subscription.*` events own status; a 2026-06-16 incident showed a
  trialing coach wrongly flipped to active without this guard). For a COACH
  upsert, when the coach sub **transitions into PAID `active`**, the handler also
  supersedes the coach's own personal consumer sub (refund unused remainder +
  cancel immediately) — see the "coach plan supersedes their own personal
  consumer sub" invariant above.
- `subscription_deleted` → mark cancelled (stamping `cancelled_at` from the
  EVENT's `occurred_at`, not processing time, so a webhook replay can't rewrite
  it; **also pin `current_period_ends_at` to the access cutoff** —
  `c.currentPeriodEndsAt ?? cancelled_at` — since `gateForApp` grants a cancelled
  user access until that date, an IMMEDIATE cancel where Paddle nulls the billing
  period must cut access NOW instead of lingering at a stale future period-end;
  fixed 2026-06-24). **Bundled-access guard (2026-07-07):** after the row write,
  the handler checks `isEntitledToApp(env, userId, null)` (`ownSub` pinned to
  null so the just-cancelled sub itself can never satisfy the check — only the
  OTHER coverage sources count: active coach bundle, household-owner sub,
  sponsored seat). When the user REMAINS entitled — chiefly the coach-plan
  supersede's own cancel webhook, but equally a household member or seat-covered
  client dropping a redundant personal sub — the churn side effects below are
  ALL skipped (no Plaid revoke, no cancellation lifecycle, no
  `subscription_cancelled` email; the supersede path already sends its own
  truthful notice) and only the row write + `track()` happen. The founder
  account also always passes this check via `isEntitledToApp`'s platform-admin
  override (2026-07-07 — see §Platform-admin billing bypass), so the admin
  cancelling their own personal sub never triggers the teardown. An error in
  the entitlement check propagates so the event is marked `failed` and retried.
  Only when the user is NOT otherwise entitled, call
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
  re-alert; deep-links to billing). **Routes by which table owns the ref:** a
  consumer ref flips `subscriptions` → `past_due` (notify → `/app/settings/billing`);
  a COACH ref flips `coach_subscriptions` → `past_due`, busts the coach gate AND
  `invalidateSponsoredClientGates(coachId)` (a coach decline affects every
  sponsored client's coverage), notify → `/coach/settings/billing`. (Before
  2026-06-24 the handler only touched `subscriptions`, so a coach decline matched
  0 rows and the coach kept `/coach/*` access + kept sponsoring indefinitely.)
- **A `past_due` consumer is sent to the PORTAL, not checkout.** The sub is still
  live in Paddle (dunning is retrying it); `/app/settings/billing` shows the
  "Manage Billing" portal branch (update the card on the EXISTING sub), NOT
  `CheckoutButtons`. Routing `past_due` through checkout would create a SECOND
  Paddle subscription and double-bill. `needsCheckout` therefore excludes
  `past_due` (only `cancelled`/trial-expired/no-customer use checkout).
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
  bootstrapped trials get no webhook: while still `trialing` their lapse derives
  from `trial_ends_at`, and BOTH trial-emails cancel flips (the one-shot day-7
  flip and `sweepExpiredCardFreeTrials`) stamp
  `entitlement_lost_at = trial_ends_at` when flipping to `cancelled`
  (2026-07-22) — an unstamped cancelled row matches NEITHER branch of the
  reaper's pre-filter, so its Plaid items would bill forever (migration 0146
  backfilled the four prod rows flipped before the stamp existed).
- `trial_will_end` (canonical) → send trial-ending reminder. **Not emitted on
  Paddle** (no equivalent event) — present for the interface + a future
  provider.

### Referral program (2026-07-07, growth WS-9; D2 decided)

Give-a-month-get-a-month. Data: `referral_codes` (one shareable code per
user) + `referrals` (one row per REFEREE ever — UNIQUE referee_user_id;
statuses `pending → rewarded | capped`, stamped never deleted) — migration
0122, compound-core. Flow:

- **Share**: `/app/settings/refer` (nav entry; `getReferralStats`) +
  `GET /api/referrals` REST mirror (mobile screen deferred — session-handoff).
  Codes are 8 chars from an unambiguous alphabet (`lib/referrals.ts`).
  **Stat tiles lead with the CUMULATIVE `totalCount`** ("Friends joined" =
  pending + rewarded + capped; 2026-07-13) — the per-status counts are
  exclusive buckets, so a tile keyed on `pendingCount` alone DROPS when a
  referee converts (reads as breakage). `pendingCount` stays as the "still on
  trial" qualifier; `totalCount` is additive on the REST mirror.
- **Email surfacing (2026-07-09)**: the two celebratory emails — win-of-week
  ([src/workers/cron/wins.ts](../src/workers/cron/wins.ts)) and monthly report
  ([src/workers/cron/monthly-report.ts](../src/workers/cron/monthly-report.ts)
  `enqueueReportEmail`, covering both the fresh and crash-recovery enqueue
  paths) — append a small referral-nudge block carrying the user's real share
  link (`/r/<code>`). Strictly best-effort, MUST NOT affect the send: the
  producing cron resolves the code via `getReferralCodeForEmail`
  (`lib/referrals.ts`), which re-checks the share surface's eligibility at
  send time (own `subscriptions` row in `active`/`trialing` — the same
  subscription arm as `ENGAGEMENT_ELIGIBLE_SQL`; a fanout message can be
  consumed after a cancellation) and gets the code from `ensureReferralCode`
  (the SOLE code-generation path — never a second one). Ineligible user,
  missing config, or ANY error → `null` → the optional `referralCode` field
  is omitted from the email-queue message and the email renders exactly as
  before (older in-flight messages without the field ditto — the consumer
  treats absence as "no block"). The block HTML is the `referralBlock` helper
  in the consumer's `renderEmail`
  ([src/workers/queue-consumer.ts](../src/workers/queue-consumer.ts)); copy
  mirrors the refer page's reward promise (free month for BOTH sides on the
  referee's first PAID charge — never trial start; annual = 1/12 off the next
  renewal). No UTM params: these two emails carry none on any link, and
  `GET /r/[code]` drops query params on its `/signup` redirect anyway.
  `mic_ref` cookie (90d), then redirects to `/signup`. Deliberately does NOT
  seed `mic_attrib` (that cookie is consent-gated behind the banner); fires
  anonymous `referral_link_visited`.
- **Stamp**: `completePostAuth` consumes `mic_ref` on FIRST profile creation
  only (`recordPendingReferral` — self-referrals + unknown codes silently
  dropped; the cookie is cleared even for existing users). Fires
  `referral_created`.
- **Grant**: the Paddle webhook's consumer-subscription upsert calls
  `grantReferralRewardIfEligible(env, userId)` whenever status lands
  `active` — the first PAID charge is the qualification moment (never trial
  start; the local card-free trial produces no Paddle events). Idempotent:
  the row is CLAIMED `pending → rewarded` first (concurrent deliveries lose
  on `meta.changes = 0`), then discounts apply via
  **`provider.applyReferralDiscount(ref, plan)`** — a Paddle percentage
  discount (100% monthly / 8.33% annual) attached `effective_from:
  next_billing_period`. Paddle REJECTS non-recurring discounts on
  subscriptions (`subscription_one_off_discount_not_valid` — the 2026-07-13
  sandbox test failed on exactly this), so the discount is minted `recur:
  true` capped at ONE billing period via `maximum_recurring_intervals: 1`
  (Paddle drops it from the sub after that period, freeing the single
  discount slot). Provider-side state only —
  the webhook remains the sole writer of `subscriptions` rows. The referee
  side always applies (they hold the live sub that just paid); the referrer
  side applies at grant time only if they have an active paid Paddle sub
  (recorded in `referrer_discount_applied`; a local-trial/lapsed referrer
  misses that side at grant, and the reward is QUEUED — see Deferred referrer
  rewards below — with copy promising automatic later application). Over-cap
  (`REFERRAL_ANNUAL_CAP = 12` rewarded/rolling year) → status `capped`, no
  discounts, row kept for audit — **the cap is enforced INSIDE the claim
  UPDATE** (a `COUNT(*)` subquery in its WHERE, 2026-07-10), so two referees
  converting concurrently can't push the referrer past it; a cap-blocked
  claim (changes = 0, row still pending) is stamped `capped` by the follow-up
  write, while a duplicate-delivery loss stamps nothing.
- **Single discount slot — never overwrite (2026-07-10).** A Paddle
  subscription holds ONE discount; PATCHing a new one silently REPLACES
  whatever is attached (a recurring checkout promo, an earlier still-unused
  referral reward — destroyed once the one-time discount consumes the slot).
  `applyReferralDiscount` therefore GETs the sub first and resolves
  `{ applied: false, skippedReason: "existing_discount" }` on an occupied
  slot instead of overwriting. Consequences, all recorded honestly: a second
  referral converting before the first discount is consumed skips its
  referrer side at grant but stays QUEUED (Deferred referrer rewards below —
  applied at a later webhook event once the slot frees; the pre-2026-07-13
  forfeiture is fixed); a referee who checked out with a promo code keeps
  the promo, not the referral gift (referee side is deliberately NOT
  deferred — the promo was their choice at checkout). Per-side outcomes
  (`applied | no_paid_sub | existing_discount | provider_error`, plus the
  transient `deferred_claiming`) are persisted in the
  `referee/referrer_discount_outcome` columns (0136) AND the audit metadata;
  the `*_discount_applied` flags mean "applied" only.
- **Deferred referrer rewards (2026-07-13, migration 0136).** A referrer
  side that couldn't attach at grant (`no_paid_sub` — still on the local
  card-free trial or lapsed; `existing_discount` — their single Paddle slot
  was occupied) is NOT forfeited: `applyDeferredReferrerRewards`
  (`lib/referrals.ts`) runs from the SAME webhook hook as the grant (every
  consumer-sub event landing status `active`, AFTER the grant so a same-event
  referee discount takes the slot first) and re-applies the user's OLDEST
  queued row (`status='rewarded'`, `referrer_discount_applied=0`, outcome IN
  (no_paid_sub, existing_discount) — partial index in 0136). This covers both
  re-apply moments with no cron: the referrer's own first paid charge, and
  any event after the occupying discount is consumed (renewals emit
  subscription events). Claim-first on a transient `deferred_claiming`
  outcome (concurrent deliveries lose on changes=0); one row per event (the
  slot is single anyway — the next queued reward waits for the next event).
  On success → flag 1 + outcome `applied` + a distinct notification
  (dedupe `referral-reward-<id>-referrer-deferred`, annual copy = 1/12) +
  audit `referral.deferred_reward_applied`. Slot still occupied → outcome
  reverts to `existing_discount`, silently re-queued (NO notification — a
  renewal-driven retry must not spam). Provider throw → outcome
  `provider_error` + the shared admin alert, never auto-retried (same policy
  as the grant). Pre-0136 rows have NULL outcomes (reason unknown, possibly a
  provider error) and are deliberately never auto-retried. Coach twin:
  `applyDeferredCoachReferrerRewards` (`lib/coach/referrals.ts`), identical
  semantics, called from the coach-sub webhook arm.
- **Provider failure alerts the admin (2026-07-10).** Claim-first means a
  thrown `applyReferralDiscount` is NEVER retried (the row is already
  `rewarded`, the grant never throws, the webhook acks). A failure therefore
  fires `notifyAdminOfReferralDiscountFailure` (`lib/referrals.ts`, shared by
  both arms) — an in-app `system` notification to the role-resolved admin
  naming the program/side/subscription ref (dedupe
  `referral-discount-failed-<program>-<referralId>-<side>`) — for a manual
  apply in the Paddle dashboard. Failed sides are findable as `rewarded` rows
  with `*_discount_applied = 0`. A slot-occupied SKIP is expected behavior
  and does NOT alert. Notification copy branches per outcome — a free
  cycle/month is only ever promised when the discount actually attached, and
  ANNUAL-plan copy says "one month's value off your next annual renewal"
  (the prorated 1/12), never "a free billing cycle".
- **Comms**: `notify()` both sides (type `system` + `metadata.subtype
  "referral_reward"` — no notifications CHECK migration; NOT gated by the
  milestones pref), audit `referral.rewarded`, analytics
  `referral_rewarded`. Legal: a drafted §10c referral-program clause is
  PENDING founder review — Terms content is hash-pinned to the re-acceptance
  system (`__tests__/lib/legal/content-hash.test.ts`), so adding it means a
  terms-version bump + all-user re-accept; until then the refer page carries
  inline program conditions.

#### Coach-refers-coach arm (2026-07-09)

The B2B twin: a coach shares a link; when the referred coach's subscription
turns paid-`active`, BOTH coaches get one free month. Everything lives in
`lib/coach/referrals.ts` and mirrors the consumer mechanics above.

- **Data**: `coach_referrals` (migration 0127, compound-core) — a PARALLEL
  table, deliberately NOT a `kind` discriminator on `referrals` (matches the
  `subscriptions`/`coach_subscriptions` split): a discriminator would let
  `referrals`' `UNIQUE(referee_user_id)` silently swallow a coach referral
  for anyone consumer-referred in the past, and every deployed consumer query
  (incl. the webhook's consumer grant arm) would need retro-fitted `kind`
  filters. Same columns/lifecycle as `referrals` (`pending → rewarded |
  capped`, stamped never deleted). **`referral_codes` is SHARED** — one code
  per user, `ensureReferralCode` stays the sole code-generation path.
- **Share**: the "Refer a Coach" tab on `/coach/settings?tab=refer`
  (`CoachReferralCard`; `getCoachReferralStats`) + `GET /api/coach/referrals`
  REST mirror (role gate coach|admin; shape `coachReferralsResponseSchema`).
  Stats are fetched only when the tab/sheet is opened (get-or-create mints a
  code). Mobile mirrors it on the coach settings screen (Refer-a-Coach row →
  bottom sheet with native share).
- **Landing**: `GET /r/coach/[code]` sets the SAME HttpOnly `mic_ref` cookie
  the consumer landing uses (one first-touch attribution; the CONVERSION
  decides the program) and redirects to `/coaches/apply`. Fires anonymous
  `referral_link_visited` with `metadata.audience: "coach"`.
- **Stamp**: `submitCoachApplyForm` consumes `mic_ref` on a FRESH coach
  application only (`recordPendingCoachReferral`); the cookie is cleared even
  when blocked. Silently dropped: self-referrals, unknown codes, codes whose
  owner is not an APPROVED coach (a consumer's code earns no coach reward —
  though the same click still converts in the consumer program if the visitor
  signs up as a consumer instead), and referees already holding an approved
  coach profile (existing-coach referral blocked). Attribution needs no extra
  plumbing through approve → `/coach/onboarding` → checkout: the row keys on
  the referee's user id, which IS `coach_subscriptions.coach_id`.
- **Grant**: the webhook's `upsertCoachSubscription` calls
  `grantCoachReferralRewardIfEligible(env, coachId)` whenever status lands
  `active` — exactly the consumer conditions (never `trialing`; renewals and
  duplicate deliveries no-op on the claim-first `pending → rewarded`
  transition). Discounts go through the SAME subscription-generic
  **`provider.applyReferralDiscount(ref, "monthly")`** — coach plans are
  monthly-only (`lib/coach/plans.ts`), so both sides always take the 100%-off
  next-billing-period shape. Referee side needs their live coach sub; the
  referrer side applies at grant time only with an active/trialing coach sub
  (recorded in `*_discount_applied`; a miss is QUEUED and later re-applied by
  `applyDeferredCoachReferrerRewards` — see §Deferred referrer rewards). Cap
  `COACH_REFERRAL_ANNUAL_CAP = 12`
  rewarded/rolling year → `capped` — enforced INSIDE the claim UPDATE like
  the consumer arm (2026-07-10). The webhook remains the sole writer of
  `coach_subscriptions`. **The single-discount-slot rule, per-side outcome
  recording (0136 columns), deferred referrer rewards, honest copy branching,
  and the admin alert on provider failure all mirror the consumer arm** (see
  §Referral program above — same `notifyAdminOfReferralDiscountFailure`,
  `program: "coach"`). Share-surface stat tiles (CoachReferralCard + the
  mobile coach settings sheet) lead with the cumulative `totalCount`
  (additive + `.optional()` on the REST shape — mobile falls back to
  pending+rewarded), mirroring the consumer tile rule.
  The discount call is the SAME `applyReferralDiscount` the consumer arm
  uses (sandbox-verified 2026-07-13 — see §Referral program for the
  recur-capped-at-one-period shape Paddle requires); a coach-sub-specific
  sandbox run has not been done but exercises no coach-specific code.
  KNOWN OVER-GRANT (accepted v1): the 100% discount applies to the whole
  next invoice, so a coach carrying sponsored-seat OVERAGE also gets that
  month's overage quantity comped.
- **Comms**: `notify()` both coaches (type `system`, `metadata.subtype
  "coach_referral_reward"`), audit `coach_referral.rewarded`, analytics
  `referral_rewarded` with `metadata.audience: "coach"` + `coachId`.

### Checkout / portal
- Consumer: `/api/billing/checkout`, `/api/billing/portal`.
- Coach: `/api/coach/billing/checkout`, `/api/coach/billing/portal`; coach UI at
  `/coach/settings/billing`. Coach plan is selected at `/coach/onboarding`.
- Both go through `provider.createCheckout` / `createPortalSession`, which
  return a hosted URL the client redirects to.
- **Coach checkout/portal gating is symmetric (2026-07-01, BILL-3).** Both
  routes require an approved coach profile (`coach_profiles.application_status
  === "approved"`), returning a bare 404 (anti-enumeration) otherwise — the
  portal route previously skipped this check that checkout already enforced.
  An unset `PADDLE_COACH_*_PRICE_ID` on checkout returns the stable
  `billing_unconfigured` code (503) with a generic message, matching the
  consumer checkout route; the specific missing env var is logged server-side
  only in `createCoachCheckoutSession` (`lib/coach/billing.ts`), never echoed
  to the client.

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
  - Consumer (monthly↔annual cycle AND/OR base↔Plus tier): `POST
    /api/billing/change-plan` (body `{ plan?, tier? }`, at least one) →
    `changeConsumerPlan` ([lib/billing/consumer.ts](../lib/billing/consumer.ts)).
    `target` specifies only the axis to CHANGE; the other is preserved from the
    current row, so a cycle switch keeps Plus as Plus and a tier switch keeps the
    cycle. (Before 2026-06-24 this resolved the BASE price unconditionally — a
    Plus subscriber switching cycle was silently downgraded to base. Fixed:
    `plan_tier` is read and threaded into `resolvePriceRef`.)
  - Coach (starter/growth/pro): `POST /api/coach/billing/change-plan` →
    `changeCoachPlan` ([lib/coach/billing.ts](../lib/coach/billing.ts)). Coaches
    have no base/Plus tier axis (consumer-only). **A downgrade that would leave
    the coach OVER the new plan's client cap is blocked** (stable code
    `over_client_limit`, with `activeClients`/`limit`) — the webhook lowers
    `client_limit` but never severs existing connections, so without the guard a
    coach could keep more clients than the cheaper tier allows. The coach must
    disconnect clients under the cap first. (Fixed 2026-06-24.)
- Both call `provider.changePlan(subscriptionRef, newPriceRef)`, which GETs the
  subscription, swaps ONLY the plan item (keeps the seat add-on + quantity), and
  PATCHes — `proration_billing_mode: prorated_immediately` on an active sub, but
  **`do_not_bill` on a TRIALING sub** (Paddle rejects any prorated/full mode for
  a trialing item change with `subscription_trialing_items_update_invalid_options`;
  the new price just applies when the trial converts — fixed 2026-06-24, was
  `prorated_next_billing_period` which 500'd every in-trial plan/tier switch). The
  route never writes the row: the resulting `subscription.updated` webhook writes
  the new plan/tier/`client_limit` and re-syncs seat overage.
- **A tier upgrade (base→Plus) MUST go through this in-place path, never a second
  checkout.** A fresh `POST /api/billing/checkout` creates a DUPLICATE Paddle
  subscription (the old base sub is orphaned in our `subscriptions` row — which is
  `ON CONFLICT(user_id) DO UPDATE`, one row per user — but stays live and billing
  in Paddle, double-charging the customer). The on-ramp `UpgradeToPlus` paywall
  tries `change-plan { tier: 'plus' }` FIRST and only falls back to checkout on
  `409 no_active_subscription` (genuinely nothing to upgrade). Fixed 2026-06-24;
  was previously a checkout-always upgrade → duplicate-subscription bug.
- **The billing page surfaces tier + the switch (2026-06-24).**
  `/app/settings/billing` "Current Plan" shows BOTH the cycle (Plan: Monthly/
  Annual) and the tier (Tier: Base / gold "Plus" badge), and renders
  `ChangeTierButton` (Base↔Plus, posts `change-plan { tier }`) next to
  `ChangePlanButton` (cycle) for any live paid/trialing sub. Mobile's read-only
  subscription screen shows the tier badge too (login-only — no switch there).
  Before this, the page showed only the cycle and had no tier-downgrade path.
- **Tier change reflects immediately (optimistic gate cache, 2026-06-24).**
  After `provider.changePlan` succeeds, `changeConsumerPlan` optimistically
  patches `plan_tier` on the user's `sub-gate:<userId>` KV row, so feature gates
  (`isPlusTier`) flip the instant the route returns — the user does NOT wait on
  the `subscription.updated` webhook (seconds) + the 300s gate-cache TTL. The
  webhook stays the single source of truth (it overwrites D1 + busts the key,
  reconciling). Only `plan_tier` is gated, so that's all that's patched; the
  acting user is always a sub OWNER (members can't reach the route — no own live
  sub), and household members reconcile via the webhook's household bust. Without
  this, a downgrade left stale Plus access (or an upgrade left a paid user locked
  out) for up to the TTL — the gate cache is only (re)warmed on a miss, so one
  stale re-warm pinned the old tier. (The billing-page DISPLAY still reads D1, so
  the Tier row catches up when the webhook lands a few seconds later.)
- **The gate cache has two warmers — `middleware.ts` (web) and
  `/api/mobile/boot` (mobile) — and each must only ever write a COMPLETE
  entry.** `middleware.ts` WARMS `sub-gate:<userId>` only on an `/app/*`
  request: the household-owner-sub / sponsored-seat lookups are guarded on
  `isAppRoute`, so on a coach/other route those bundle fields aren't computed,
  and it must NOT write a `sub-gate:<userId>` entry on a non-app route — a
  partial entry (bundle fields false/null) would be read as a cache HIT by a
  following `/app/*` request and wrongly deny a household member / sponsored
  client for up to the TTL (the "repopulate on next request" never fires
  because there's no miss). Fixed 2026-06-24; the next `/app/*` request does a
  correct cold read + write. `/api/mobile/boot` (2026-07-10) warms the SAME
  key on every boot — mobile-only users never touch the web middleware, so
  without this their gate cache sat permanently cold, forcing every other
  `/api/*` read that consults it (`resolvePlanTier`'s fast path, the coach
  directory's entitlement gate, etc.) back to D1. Boot is immune to the
  partial-entry hazard above: unlike middleware it isn't route-guarded, so it
  always computes and writes the FULL bundle-field set (own sub, coach sub,
  household-owner sub, sponsored seat) on every call.
- **Stable error codes** (mobile + web depend on them — never rename):
  `no_active_subscription` (no live sub / no `billing_subscription_ref` — run
  checkout instead), `same_plan` (already on the target plan+tier), `price_missing`.
- Consumer UI: the `AnnualUpsellBanner` "Upgrade now" + the billing page's
  `ChangePlanButton` (cycle, both directions) + the `UpgradeToPlus` paywall
  (tier) call the route; the "submitted — updates shortly" + reload pattern
  accounts for webhook lag. Initial selection (no live sub) still uses checkout.
  Mobile mirror: none — mobile billing is read-only by design (store-safe), so
  there is no `change-plan` call to mirror.
- **Monthly→annual switch EMAIL (2026-07-09).** The `AnnualUpsellBanner` gets
  an email complement: ONE once-ever nudge (`annual-switch.ts`, monthly on the
  2nd in the consumer worker's 09:00 dispatcher) to `plan='monthly'` /
  `status='active'` subs with ≥90-day tenure and `cancel_at_period_end = 0`.
  Savings are derived per tier from `pricing-constants` (12 × monthly −
  annual — never hard-coded); CTA `/app/settings/billing` (the switch itself
  still flows through `ChangePlanButton` → `change-plan` → webhook write).
  Full selection contract:
  [background-jobs-and-workers.md](background-jobs-and-workers.md)
  (`annual-switch.ts` bullet).

### In-app cancellation flow (consumer)
- **Pre-cancellation screen (Gap 5): `/app/settings/cancel`** — linked from the
  billing page, one screen, no dark patterns. States what's lost (Plaid
  connections removed; coach connection paused; partner loses access when the
  user owns a household) and what's kept (budget setup + transaction history,
  restorable for 12 months), then a single "Continue to cancel" action into
  `CancelSubscriptionFlow`. Users with nothing cancellable bounce back to
  billing.
- UI: `CancelSubscriptionFlow` (opened from `/app/settings/cancel`) — reason
  capture → **reason-targeted save offer (2026-07-07, growth WS-6)** → pause
  offer → confirmation. Portal cancel still works but captures no reason.
  - **The offer step branches on the step-1 reason** and only renders when an
    offer applies: `too_expensive` → Plus→Base downgrade (only when
    `plan_tier='plus'`) and/or monthly→annual switch (only when
    `plan='monthly'`), both accepted via the existing
    `POST /api/billing/change-plan` (single-writer preserved — the webhook does
    the row write); `not_using_enough` → a human-coach nudge that closes the
    dialog into `/app/find-a-coach`. All other reasons skip straight to the
    pause step (the pre-WS-6 flow, unchanged). An accepted plan/tier offer
    lands on a "you're staying" confirmation and refreshes the page; offer
    acceptance is observable via change-plan's existing audit/analytics (no
    new event vocabulary). The pre-cancellation page passes
    `currentPlan`/`currentTier` from the subscriptions row; local free-trial
    rows never reach this flow (no `billing_subscription_ref` → bounced at
    the pre-cancellation screen).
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
  email-only).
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

## Store billing (Apple IAP LIVE 2026-08-01 + Google Play Billing — server/mobile IN TREE 2026-08-01, Play Console setup pending)

Context: iOS build 66 was rejected under App Review 3.1.1 (subscription-gated
app with no IAP); build 68 with StoreKit subscriptions was APPROVED and
released 2026-08-01 (production App Store Server API auth + the webhook
round-trip live-verified the same day; first production Apple rows renewing
cleanly). Google Play Billing (Part 2 — same architecture) landed its server
module + Android purchase UI in tree 2026-08-01. Remaining for Google: Play
Console subscriptions (products `base`/`plus` × base plans
`monthly`/`annual` — ids must match [packages/shared/iap.ts](../packages/shared/iap.ts)
exactly), merchant/payments profile, Pub/Sub topic + OIDC push subscription,
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret, then the license-tester matrix
(G5). Full execution plan + decision log:
[docs/apple-iap-plan.md](../docs/apple-iap-plan.md).
Purchase UI: `PlanPicker` on the Paywall + subscription settings (`expo-iap`
on BOTH platforms; verify-then-finishTransaction ordering; Restore). Web
guards: the six billing routes 409 `store_billed` on a live store-billed row;
`/app/settings/billing` shows a read-only per-store card (App Store / Google
Play copy). Purchase-surface visibility is `canPurchaseSubscription`
([mobile/lib/iap.ts](../mobile/lib/iap.ts)): both store platforms, hidden for
coaches, sponsored/household-covered users (`householdCovered` boot field),
and any live paid sub on any provider.

**Invariants (MUST / MUST NOT):**

- **Single-writer-per-provider.** `subscriptions.billing_provider` (0149)
  says who bills a row. [lib/billing/apple/sync.ts](../lib/billing/apple/sync.ts)
  `syncAppleSubscription` is the SOLE writer of `'apple'` rows, fed by exactly
  two callers: `POST /api/webhooks/apple` (App Store Server Notifications V2)
  and `POST /api/billing/apple/verify` (the app, post-purchase/restore —
  bearer-authed via `getApiUser`). [lib/billing/google/sync.ts](../lib/billing/google/sync.ts)
  `syncGoogleSubscription` is the SOLE writer of `'google'` rows, fed by
  exactly two callers: `POST /api/webhooks/google-play` (RTDN via Cloud
  Pub/Sub push) and `POST /api/billing/google/verify` (bearer-authed). The
  Paddle webhook remains the sole writer of `'paddle'` rows. Cross-provider:
  each writer REFUSES to overwrite ANY other provider's LIVE ref-carrying row
  (Paddle side: `store_billed_row_conflict` guard in
  `handleSubscriptionUpsert`; store side: `apple_provider_conflict` /
  `google_provider_conflict`) — Sentry-alerted, never auto-resolved. Lapsed/
  cancelled rows and the ref-less bootstrap trial row are takeover-able in
  ANY direction (win-back via another channel is legitimate; the takeover
  restamps `billing_provider`).
- **Never trust an inbound store payload.** Inbound bodies (Apple webhook
  JWS + client-submitted transaction ids; Google RTDN Pub/Sub messages +
  client purchase tokens) are HINTS: parse unverified, extract a transaction
  id / purchase token, then fetch authoritative state from the store's own
  server API — Apple: App Store Server API (ES256 JWT,
  [lib/billing/apple/server-api.ts](../lib/billing/apple/server-api.ts));
  Google: Play Developer API `purchases.subscriptionsv2.get`
  (service-account OAuth, [lib/billing/google/play-api.ts](../lib/billing/google/play-api.ts)).
  Never write anything decoded from an inbound payload — a forged POST
  triggers a re-fetch of real state, a no-op. There is deliberately NO local
  JWS x5c verification (unreliable in workerd; unnecessary under this model).
  The Google webhook additionally verifies the Pub/Sub push OIDC token
  (issuer accounts.google.com, audience `GOOGLE_PLAY_RTDN_AUDIENCE`, Google
  JWKS via `jose`) as defense-in-depth, and RTDN notification TYPES are
  logged but never branched on for business logic. Dedup: `webhook_events`
  `source='google-play'`, `payload_hash = message.messageId`, same
  status-aware branches as Paddle/Apple.
- **Environment fallback is mandatory (Apple).** App Review purchases are
  SANDBOX transactions against the production app; the API client tries
  `APPLE_IAP_ENV`'s env and retries the other on not-found. Removing this
  breaks the reviewer's own purchase → instant re-rejection.
- **ACKNOWLEDGE within 3 days (Google — THE Play-critical invariant).**
  Google auto-refunds and revokes any subscription purchase not acknowledged
  within 3 days of purchase. `syncGoogleSubscription` acknowledges
  (`purchases.subscriptions.acknowledge`) immediately after a granting row
  write whenever `acknowledgementState` is PENDING. An ack failure is loud
  (Sentry `google_ack_failed` + metric) and surfaces as `acknowledged:false`;
  the webhook route converts that into a FAILED event so Pub/Sub redelivery
  retries the ack through the same idempotent sync. The verify path's safety
  net is the SUBSCRIPTION_PURCHASED RTDN that always follows a purchase. A
  double-ack race answers 400 and is treated as success.
- **Product classification mirrors Paddle's unknown-price contract:** ids not
  in the catalog ([packages/shared/iap.ts](../packages/shared/iap.ts) canonical;
  [lib/billing/apple/products.ts](../lib/billing/apple/products.ts) +
  [lib/billing/google/products.ts](../lib/billing/google/products.ts) exact
  mirrors, jest-guarded like brand.ts) are dropped + alerted, never guessed.
  Apple keys on the flat product id; **Google keys on the `(productId,
  basePlanId)` PAIR** (`base`/`plus` × `monthly`/`annual` — Play's 3-level
  product model). Apple status map: 1→active, 2→cancelled, 3→past_due,
  4→active (grace is ON in ASC — live-verified 2026-07-30; Apple requires
  entitlement retained during grace, and `GRACE_PERIOD_EXPIRED` → status 3 →
  past_due), 5→cancelled, unknown→cancelled; `autoRenewStatus=0` while active
  → `cancel_at_period_end`. Google status map (`subscriptionState`):
  ACTIVE→active; IN_GRACE_PERIOD→active (Google mandates access retained);
  CANCELED→active + `cancel_at_period_end` while paid-through, cancelled once
  past expiry; ON_HOLD→past_due (Google mandates access revoked);
  PAUSED→paused (pause is OFF in Play Console — mapping reserved);
  EXPIRED/unknown→cancelled; PENDING → NO write (verify answers 409
  `purchase_pending`; the purchase completes via RTDN later).
- **Correlation:** existing row by `billing_subscription_ref` (Apple:
  `originalTransactionId`; Google: `purchaseToken`, ALSO matched by
  `linkedPurchaseToken` — an upgrade/resubscribe ROTATES the token and the
  row follows the rotation onto the new one) → the verify caller's
  authenticated id (a mismatch vs the purchase's account stamp or an
  already-bound row returns `wrong_account`, never re-homes) → the account
  stamp (Apple `appAccountToken` / Google `obfuscatedExternalAccountId` — our
  user UUID, stamped at purchase) validated against `profiles`.
  `FAMILY_SHARED` Apple transactions are refused + alerted (Family Sharing is
  off by decision — irreversible toggle; Play has no subscription family
  sharing).
- **Row semantics identical to Paddle:** same `entitlement_lost_at`
  set-once/clear, comp columns CLEARED when a real Apple sub lands (0148 rule),
  `trial_ends_at` forced NULL (no Apple intro offers — the local card-free
  trial covers trials). Teardown on entering `cancelled` runs the SAME
  bundled-access guard (`isEntitledToApp` with own sub excluded) before Plaid
  revoke + `applyCancellationLifecycle` + the cancellation email; reactivation
  lifecycle on cancelled→active. Gates/tier/reaper/crons stay provider-blind.
- **NO referral grant on store-billed conversions (Apple or Google)** —
  rewards are Paddle-side discounts that can't attach to a store sub
  (spec-documented limitation; pinned by both sync tests).
- **NO renewal-receipt email** — the stores send their own receipts.
- **Android in-app cancel path is policy-mandatory.** Once Play Billing sells
  subscriptions, Google requires an in-app route to cancellation — the
  "Manage in Google Play" affordance (subscription settings + the past_due
  Paywall, deep-linking `play.google.com/store/account/subscriptions?sku=…`)
  must never be removed while Android sells subs. Web-billed (Paddle) rows on
  Android stay Netflix-style read-only with NO website mention (anti-steering
  G0) — never reintroduce a URL into an Android-visible purchase-context
  string.
- **Stable codes (mobile contract, never rename):** `apple_not_configured`,
  `transaction_not_found` (shared slug with the transactions routes — the
  PlanPicker overrides its copy in the purchase context; the iap layer retries
  it as store-side propagation lag), `unknown_product`, `wrong_account`,
  `family_shared`, `provider_conflict`, `apple_unavailable` (deliberately NOT
  `provider_unavailable`, which belongs to home-value), and `store_billed`
  (409 from all six web billing routes via
  [lib/billing/store-billed-guard.ts](../lib/billing/store-billed-guard.ts) —
  provider-neutral by design). The Google verify route adds
  `google_not_configured`, `google_unavailable`, `purchase_pending`, and
  SHARES `transaction_not_found` / `unknown_product` / `wrong_account` /
  `provider_conflict` with the Apple route (same mobile copy on purpose).
- **Boot contract:** `subscription.billingProvider` (`"paddle"|"apple"|"google"`,
  additive-optional) on `GET /api/mobile/boot` — mobile branches management UI
  on it (Phase 4).
- Env (Apple): `APPLE_IAP_ISSUER_ID` / `APPLE_IAP_KEY_ID` /
  `APPLE_IAP_PRIVATE_KEY` (secrets, set together) + `APPLE_IAP_ENV` (wrangler
  var; prod=production, dev=sandbox) + optional `APPLE_IAP_BUNDLE_ID`. Main
  worker only. Unset = webhook 503s, verify returns `apple_not_configured`.
- Env (Google): `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (secret — SA key with
  androidpublisher access granted under Play Console → API access; raw or
  base64 JSON) + `GOOGLE_PLAY_PACKAGE_NAME` / `GOOGLE_PLAY_RTDN_AUDIENCE`
  (wrangler vars). Main worker only. Unset = webhook 503s, verify returns
  `google_not_configured`. `/api/webhooks/google-play` is in the Cloudflare
  "Webhook Fix" WAF skip rule (added 2026-08-01 — Pub/Sub's servers can't
  solve SBFM challenges, same precedent as Apple/Sanity).
- Tests: `__tests__/lib/billing/apple/*` (products, jwt round-trip, server-api
  env fallback, sync invariants), `__tests__/lib/billing/google/*` (products
  pair-classification, play-api normalization + 401-retry + ack idempotency,
  sync invariants incl. the ack tripwire + token rotation),
  `__tests__/app/api/webhooks/apple.test.ts`,
  `__tests__/app/api/webhooks/google-play.test.ts` (OIDC gate, dedup
  branches, ack-failure → event failed),
  `__tests__/app/api/billing/apple-verify.test.ts`,
  `__tests__/app/api/billing/google-verify.test.ts`,
  `__tests__/app/api/webhooks/paddle-store-billed-guard.test.ts`,
  `packages/shared/__tests__/iap-sync.test.ts` (both catalogs).

## Edge cases & rationale

- **Household bundling breaks per-user cost assumptions.** A household bundles up
  to `MAX_HOUSEHOLD_MEMBERS` people onto the owner's single subscription via
  `gateForApp`. Each member links their own Plaid accounts, so cost scales per
  member while revenue stays flat at one sub — the per-household Plaid breakeven
  sits around the 3rd–4th member. **Set to 2 (2026-06-24): owner + one partner
  (a couple), the ~95% case.** A 6-person household lost ~$7/mo; capping at 2
  protects margin with no cost to the common case. The ceiling is enforced at
  BOTH invite and redemption in `lib/household.ts`, so changing it never kicks an
  existing member — it only governs NEW invites. Larger families are a FUTURE
  paid expansion (per-seat, mirroring the coach seat-overage machinery); raise
  this only once that per-seat billing exists, or households go negative again.
  The per-household connected-account cap (`PLAID_MAX_HOUSEHOLD_ACCOUNTS`, 20) +
  the margin alert (`checkHouseholdMargin`) remain as secondary backstops. See
  [plaid-integration.md](plaid-integration.md) for the cost math.
- **Planned, not implemented: Pro "covers connected clients".**
  `coach_subscriptions.covers_client_subscriptions` exists but is unread. The
  Phase-1 plan (flip to 1 in webhook on Pro; `gateForApp` grants `/app` to that
  coach's connected clients; surface "Your coach covers your subscription") is
  documented in CLAUDE.md. Do not assume it is live.
- **Coaches must not pay twice.** The bundle exists specifically so a coach paying
  for the practice platform isn't also charged $9.99/mo for the app they use with
  clients. A coach who ALREADY had a personal consumer sub when they upgraded to a
  coach plan is reconciled automatically: on the coach sub's transition into paid
  `active`, `supersedeConsumerSubForCoach` cancels the personal sub and refunds
  its unused prorated remainder (see the supersede invariant + webhook flow
  above). This closes the gap where a coach kept an active — and duplicative —
  personal `subscriptions` row after subscribing as a coach.

## Implemented by

- `lib/billing/provider.ts` — `BillingProvider` interface + canonical types
  (`CanonicalBillingEvent`, `CanonicalSubscriptionData`, `BillingPriceRefKey`,
  `SeatPaymentDeclinedError`); `lib/billing/index.ts` — `getBillingProvider()`
  resolver (Paddle-only; throws on a stale `BILLING_PROVIDER=stripe`)
- `lib/billing/providers/paddle.ts` — the sole provider implementation: outbound
  seam (resolvePriceRef/ensureCustomer/checkout/portal/changePlan/cancel/pause/
  resume/syncSeatQuantity/`refundProratedRemainder` — prorated partial refund via
  `POST /adjustments`) AND inbound `parseWebhook` (`Paddle-Signature` HMAC +
  event→canonical mapping, `classifyPaddlePrice`, `primaryPaddlePrice`,
  `pollSubscriptionChargeCompleted`)
- `lib/billing/consumer.ts` — `changeConsumerPlan` (in-place monthly↔annual switch)
- `lib/billing/comp.ts` — `grantComp`/`revokeComp`/`isCompRow`/`getCompGrant`
  (complimentary grants, §Comp grants); admin surface `adminSetComp` in
  `app/(admin)/admin/users/actions.ts` + `CompToggle.tsx`
- `app/api/webhooks/paddle/route.ts` — the only subscription writer *(sole
  exception: `lib/billing/comp.ts`, see §Comp grants)*; dispatches
  on `CanonicalBillingEvent`, processor-neutral. Houses
  `supersedeConsumerSubForCoach` (auto-cancel+refund of a coach's redundant
  personal consumer sub on coach-sub activation)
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
- `__tests__/lib/billing/comp.test.ts` — comp grants, real-SQL (TEST-1
  harness, so it also proves migration 0148 applies): a comp row passes
  `gateForApp` + reads as Plus; taking over an expired cancelled trial clears
  `entitlement_lost_at` (else the reaper later revokes their Plaid items);
  grant refuses a live Paddle sub but takes over a cancelled one with stale
  refs; re-grant preserves the original `comp_granted_at`; revoke refuses a
  non-comp row
- `__tests__/lib/billing/refund-prorated.test.ts` — `refundProratedRemainder`
  proration math + idempotency (already-refunded → null, not a throw)
- `__tests__/app/api/webhooks/paddle.test.ts` — coach-plan supersede: fires
  refund+cancel on transition into active; no-op while trialing / on renewal /
  when the coach has no personal sub; `refund_rejected` is a passive alert (200,
  no state change); a cancel failure after a successful refund still audits
  `cancelSucceeded: false` (metadata `{refundedCents, cancelSucceeded}`) rather
  than losing the outcome; webhook dedup reprocesses a `failed`/`received` prior
  delivery and acks-but-alerts a `dead_letter` retry
- `__tests__/lib/billing/paddle-webhook.test.ts` — `adjustment.updated` mapping:
  rejected/reversed refund → `refund_rejected`; approved refund or a non-refund
  adjustment → `unhandled` (no false alert)
