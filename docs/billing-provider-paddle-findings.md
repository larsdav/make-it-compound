# Billing-provider abstraction — Paddle pressure-test findings

**Date:** 2026-06-15
**Context:** We abstracted both the outbound payment seam AND the inbound webhook
behind `BillingProvider` (`lib/billing/`) so a second processor (Paddle, as a
warm standby against a Stripe account freeze) is a drop-in implementation. This
doc records what implementing Paddle (`lib/billing/providers/paddle.ts`) revealed
about whether the interface fits Paddle Billing's model.

**Build status (2026-06-15):** the Paddle provider is now **built out**, not a
skeleton — `resolvePriceRef`, `ensureCustomer`, `createCheckout`,
`createPortalSession`, cancel/pause/resume, the decrease path of
`syncSeatQuantity`, and a full `parseWebhook` (Paddle-Signature HMAC + event
mapping) are written to documented Paddle shapes. It is **UNVERIFIED against a
live/sandbox account** and not the active provider (`BILLING_PROVIDER` defaults
to `stripe`). The two real divergences (checkout mode, seat charge-before-grant)
remain and are the gating work before going live — see below.

**Bottom line:** the interface type-checks for Paddle and 5 of 7 methods map
cleanly. Two areas strain — **checkout** (idiomatic path differs) and
**seat-overage immediate charge** (no synchronous charge-verify-rollback). Plus
one config-layer coupling (price-id resolution) that lives outside the
interface. None of these block the abstraction; they scope the real Paddle work.

## Method-by-method fit

| Method | Verdict | Notes |
|---|---|---|
| `ensureCustomer` | **FIT** | Paddle `POST/GET /customers`. Paddle dedupes by email itself (409 carries the existing id) vs Stripe's always-create — retrieve-or-create contract still holds. Paddle "archives" rather than deletes. |
| `createPortalSession` | **FIT** | `POST /customers/{id}/portal-sessions` → `urls.general.overview`. Minor: Paddle has **no per-session `return_url`** (it's an account setting) — `input.returnUrl` is ignored. |
| `scheduleCancelAtPeriodEnd` | **FIT** | `POST /subscriptions/{id}/cancel` `effective_from=next_billing_period`; `scheduled_change.effective_at` is the end date. |
| `pauseCollection` | **FIT (better than Stripe)** | `POST /subscriptions/{id}/pause` takes `resume_at` directly — the interface already threads `resumesAt`, so it's a cleaner fit here than Stripe's `pause_collection`. |
| `resumeCollection` | **FIT** | `POST /subscriptions/{id}/resume`. |
| `createCheckout` | **STRAIN** | See below. |
| `changePlan` | **FIT** | Added after the original analysis (in-place upgrade/downgrade — Paddle's portal can't switch plans). `PATCH /subscriptions/{id}` resending `items[]` with the plan price swapped (seat add-on preserved); `prorated_immediately` on an active sub, `prorated_next_billing_period` on a trial. Drives both `/api/billing/change-plan` (consumer) and `/api/coach/billing/change-plan`. Tests: `__tests__/lib/billing/change-plan.test.ts`. |
| `syncSeatQuantity` | **GAP** | See below. |

## STRAIN: checkout

- Paddle's **idiomatic** checkout is client-side **Paddle.js** (price IDs + a
  client-side token + inline/overlay), not a server-returned redirect URL.
- A hosted **URL** *is* available via a Transaction's `checkout.url`, but only
  when a "default payment link" is configured in Paddle settings. The skeleton
  uses that path so the existing `POST → { url } → client redirects` route +
  mobile contract keep working unchanged.
- **If we ever want Paddle.js inline checkout**, the interface needs a second
  shape returning `{ clientToken, priceRefs }` instead of `{ url }`. Not needed
  for a hosted-redirect cutover; flagged so it's a known decision.
- **Trial / promo codes / payment-method-collection** knobs live on the Paddle
  Price/Transaction differently than Stripe's Checkout Session. Notably
  `grantTrialDays` (first-checkout-only trial) can't be honored at transaction
  time — Paddle trials are modelled on the **Price** (`trial_period`). The
  coach first-checkout-only-trial rule would need a trial price or a
  subscription-level trial, decided up front.
- **Customer-ref pre-persist (2026-06-16 fix).** The webhook correlates a
  `subscription.created` back to our user/coach primarily via
  `billing_customer_ref`; the transaction `custom_data` (`mic_user_id`/`coach_id`)
  is NOT guaranteed to propagate onto the subscription object, so it can't be the
  only link. Both checkout paths now `ensureCustomer` and persist
  `billing_customer_ref` to D1 **before** redirecting (coach: `lib/coach/billing.ts`;
  consumer: `app/api/billing/checkout/route.ts` — previously the consumer path
  skipped this and relied on `custom_data` propagation, which would have left a
  paying user gated if Paddle didn't copy it). SANDBOX-VERIFY whether `custom_data`
  does propagate, but the pre-persist makes correlation robust either way.

## Seat-overage immediate charge — IMPLEMENTED (poll-confirm, fail-closed)

This was the hard boundary called out from the start; it's now handled WITHOUT
changing `sponsorClient()` or the Stripe path.

- The **background/decrease** path: `PATCH /subscriptions/{id}` resending the
  full `items[]` (plan item preserved — Paddle replaces the array wholesale)
  with `proration_billing_mode: do_not_bill` / `prorated_next_billing_period`.
- The **`chargeNowOnIncrease`** path: capture the subscription's latest
  transaction id (`latestTransactionId`) **before** the PATCH, PATCH with
  `prorated_immediately`, then **poll for the NEW proration transaction**
  (`pollProrationChargeCompleted`, 6×1.5s) to a terminal state. The poll only
  evaluates a transaction whose id differs from the pre-PATCH baseline, so a
  pre-existing already-settled charge can never falsely confirm the proration
  (the 2026-06-16 stale-transaction guard — before it, the "latest transaction"
  could be the original subscription charge, granting a seat without the
  proration ever being collected). `completed`/`paid` → success;
  `canceled`/`past_due` or timeout (incl. no new txn appearing) → revert the
  quantity (`do_not_bill`) and throw `SeatPaymentDeclinedError`. Because the
  confirmation is synchronous (within the request), `sponsorClient`'s existing
  write-row → charge → rollback-on-throw flow stays fail-closed unchanged — a
  seat is never granted unpaid, and the client's gate cache is only busted after
  the charge confirms.
- **Why not invert sponsorClient** (the earlier plan): the poll achieves the
  same "confirm before the request returns success" guarantee without a
  provider-specific reordering, so the shared flow is untouched.
- Tests: `__tests__/lib/billing/paddle-seats.test.ts` (plan-item preservation,
  confirmed-charge success, declined-charge revert+throw, and the stale-txn
  guard — no new proration txn fails closed).
- **SANDBOX-VERIFY:** the `GET /transactions?subscription_id=…` shape + the
  status vocabulary (`completed|paid|canceled|past_due`), and whether automatic
  collection completes within the poll window in practice. The residual edge —
  charge succeeds at Paddle *after* our timeout (we'd revert + the caller rolls
  back, but the proration was charged) — is rare; the reconcile-seats sync
  re-aligns quantity, and the small proration would need manual reconciliation.

## Config-layer coupling — RESOLVED (price map is now provider-owned)

Originally `priceRef` resolution read `STRIPE_*_PRICE_ID` directly in the
checkout routes. Fixed: `BillingProvider.resolvePriceRef(key)` now owns outbound
price resolution per provider (Stripe → `STRIPE_*_PRICE_ID` via the existing
`coachPriceIdForPlan`/`coachSeatPriceId`; Paddle → `PADDLE_*_PRICE_ID`), and
inbound classification lives in each provider's `parseWebhook`
(`classifyPaddlePrice` mirrors the Stripe `subscriptionKindForPriceId` +
`planForPriceId`). Consumer checkout, coach checkout, and the sponsored-seat
paths all go through `resolvePriceRef` — no route or lib touches a
processor-named price env var anymore. Set the `PADDLE_*_PRICE_ID` vars
(CLAUDE.md) and the mapping is complete.

## Inbound webhook — DONE (unverified against sandbox)

`provider.parseWebhook` is implemented for Paddle: it verifies the
`Paddle-Signature` HMAC (`ts;h1` over `${ts}:${rawBody}`, keyed by
`PADDLE_WEBHOOK_SECRET`, via Web Crypto so it runs on Workers) and maps Paddle
events → the same `CanonicalBillingEvent` the Stripe side produces:

| Paddle event | Canonical |
|---|---|
| `subscription.created` / `subscription.updated` | `subscription_upsert` |
| `subscription.canceled` | `subscription_deleted` |
| `transaction.completed` | `payment_succeeded` (`isRenewalCycle` = `origin === "subscription_recurring"`) |
| `transaction.payment_failed` | `payment_failed` |
| anything else | `unhandled` |

Notes / caveats baked into the mapping:
- Paddle has a real `paused` status (no Stripe `pause_collection` trick needed).
- Paddle models **trials on the Price**, so there's no top-level trial-end
  timestamp → `trialEndsAt` is `null`, and there is **no `trial_will_end`
  equivalent** (trials lapse via a `subscription.updated`). The Stripe-only
  trial-ending email simply won't fire on Paddle.
- `cancelAtPeriodEnd`/`cancelAt` come from `scheduled_change.action === "cancel"`.
- The webhook route (`/api/webhooks/stripe`) is already processor-neutral and
  keys idempotency on `provider.id` + the event id, so pointing a Paddle
  notification destination at it works; you may instead add `/api/webhooks/paddle`
  that calls the same handler. Open decision.

**Still needs a sandbox to verify** the exact field paths (`current_billing_period.ends_at`,
`custom_data`, `items[].price.id`, `transaction.origin`) against real payloads.

## Verdict on the interface

No breaking interface change was needed — the interface type-checks for both
providers and the strains are about *semantics/config*, not the method contract.
`resolvePriceRef` was added (a non-breaking addition) to move price resolution
behind the provider.

## Remaining work before Paddle can go live

Done this session: price map (`resolvePriceRef`), all outbound method bodies,
`parseWebhook` (HMAC + mapping). What's left:

1. **Paddle account + MoR approval** (external, long pole — start early).
2. **Sandbox-verify every call** — exact request/response field paths for
   customers, transactions/checkout, subscription cancel/pause/resume, and the
   webhook payloads. Everything is written to docs but untested against real
   responses.
3. **Checkout — BLOCKED on a Default Payment Link.** Confirmed in sandbox:
   `POST /transactions` returns `transaction_default_checkout_url_not_set` until
   a Default Payment Link is set in Paddle → Checkout settings. Paddle Billing's
   "hosted" link points to a page running **Paddle.js** (not a no-code hosted
   page like Stripe), so either (a) set the link to a minimal Paddle.js
   `/checkout` page we build (needs the public client-side token), or (b) go
   full Paddle.js inline (a `{ clientToken, priceRefs }` interface variant +
   web/mobile UI changes). Plus coach trial modelling (trial Price). **This is
   the current blocker for end-to-end sandbox testing.**
4. ~~Seat charge-before-grant~~ — **DONE** (2026-06-15). `syncSeatQuantity`'s
   charge path bills `prorated_immediately` then polls the transaction to a
   terminal state, reverting + throwing on non-collection — fail-closed within
   the request, so `sponsorClient` + Stripe are unchanged. Sandbox-verify the
   transaction status vocabulary + poll-window timing.
5. **Webhook endpoint:** point a Paddle notification destination at the existing
   `/api/webhooks/stripe` handler (processor-neutral) or add `/api/webhooks/paddle`.
6. ~~Set the `PADDLE_*` env vars and flip `BILLING_PROVIDER=paddle` (dev first)~~
   — **DONE for dev** (2026-06-15): vars + secrets set on both dev workers,
   deployed, dev runs on Paddle sandbox.
