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

## GAP: seat-overage immediate charge (the hard boundary)

This is exactly the boundary called out from the start.

- The **background/decrease** path fits: `PATCH /subscriptions/{id}` with
  `items[]` + `proration_billing_mode` (`prorated_next_billing_period` /
  `do_not_bill`).
- The **`chargeNowOnIncrease` + fail-closed rollback** path does **not** map.
  Stripe's flow is: bump quantity → create invoice → finalize → `pay` (throws
  on decline) → void + revert on failure, all synchronously, so a seat is never
  granted unpaid. Paddle's `prorated_immediately` creates a transaction and
  collects **asynchronously**; on failure it moves the subscription toward
  `past_due` rather than letting us atomically void+revert before granting.
- **Required redesign on Paddle:** charge the seat as a standalone one-time
  **Transaction** and confirm it reaches `completed` **before** writing the
  `sponsored_seats` row — i.e. invert the order vs the current "write row →
  sync overage → roll back on decline." The skeleton throws
  `SeatPaymentDeclinedError` on this path so callers fail closed today.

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
3. **Checkout decision:** hosted-URL (needs a default payment link configured in
   Paddle) vs Paddle.js inline (needs a `{ clientToken, priceRefs }` interface
   variant + web/mobile UI changes). Plus coach trial modelling (trial Price).
4. **Seat charge-before-grant (the one real GAP):** invert `sponsorClient()` in
   `lib/coach/sponsorship.ts` so the Paddle path creates + confirms a one-time
   Transaction (`completed`) BEFORE writing the `sponsored_seats` row. Until
   then `syncSeatQuantity` throws on the charge path so we never grant an
   unverified seat (Stripe's synchronous flow is unchanged).
5. **Webhook endpoint:** point a Paddle notification destination at the existing
   `/api/webhooks/stripe` handler (processor-neutral) or add `/api/webhooks/paddle`.
6. Set the `PADDLE_*` env vars and flip `BILLING_PROVIDER=paddle` (dev first).
