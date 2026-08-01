# Store Billing — Apple IAP (StoreKit 2) + Google Play Billing — Implementation Plan

**Status: Part 1 (Apple) SHIPPED — build 68 approved + released 2026-08-01**
(after a 3.1.2 metadata-only round-trip: the Terms-of-Use link had to be added
to the App Description; the binary was already compliant). Production App
Store Server API auth + the webhook round-trip were live-verified the same
day (the pre-release 401 resolved itself on release), and the first
production Apple rows are renewing cleanly. **Part 2 (Google): G3 server +
G4 Android purchase UI landed in tree 2026-08-01** — feature-dark until
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` is set; remaining are the founder console
steps (G1/G2) and the license-tester matrix (G5). Originally drafted
2026-07-22 in response to the build-66 rejection under Guideline 3.1.1.
Update this doc as phases land, and fold the final behavior into
[specs/subscriptions-and-billing.md](../specs/subscriptions-and-billing.md) +
[specs/mobile-and-api.md](../specs/mobile-and-api.md) as each phase ships (docs
never lag code).

**The decision:** ship native StoreKit 2 auto-renewable subscriptions for the
**consumer tiers only** (Base + Plus, monthly + annual). Coach plans stay
web-only (B2B; out of review scope). Existing web/Paddle subscribers keep
signing in unchanged — once IAP exists, that's the 3.1.3(b)-compliant state.
Hand-rolled (no RevenueCat): our billing layer is invariant-dense and
single-writer-disciplined; a vendor in the money path costs more than it saves.

---

## Why the rejection happened (context for future readers)

- The app is fully gated on a subscription purchasable only at makeitcompound.com.
  The Paywall (`mobile/app/(app)/_layout.tsx` `Paywall`), subscription settings
  (`mobile/app/(app)/settings/subscription.tsx`), and `PlusUpsellCard` all name
  the website as the place to buy — Apple reads those as out-of-app purchase
  CTAs with no IAP alternative.
- The "Reader exemption" plan in `mobile/docs/app-store-metadata.md` was never
  available: reader apps are media categories (news/books/audio/video) only.
- 3.1.3(f) "free companion to a paid web tool" fails on both prongs (we show
  purchase CTAs; the app is subscription-gated, not stand-alone).
- The US-storefront link-out allowance (post-Epic, May 2025) permits steering to
  web checkout but does not waive the IAP requirement Apple cited.

## Scope

**In scope (v1):**
1. Four auto-renewable IAP products (Base $9.99/mo, $99/yr; Plus $16.99/mo, $169/yr)
   in one subscription group.
2. Server: App Store Server Notifications V2 webhook + authenticated purchase-verify
   endpoint, both writing `subscriptions` rows through one shared sync helper —
   the sole writer of Apple-sourced rows (mirrors the Paddle single-writer invariant).
3. Mobile: purchase UI on the Paywall + a "Choose your plan" section in
   subscription settings, Restore Purchases, "Manage in App Store" for
   Apple-billed users.
4. Web: guards so an Apple-billed user can't double-subscribe via Paddle, and a
   read-only "billed via the App Store" state on `/app/settings/billing`.
5. Resubmission package (review notes, ASC reply, new build).

**Out of scope for the Apple v1, tracked deliberately:**
- Google Play Billing — planned in **Part 2** below (the Android app is already
  live on Play as login-only; Part 2's G0 copy-hardening is the only urgent bit).
- US-storefront web-checkout link-out next to the IAP button (margin
  optimization; add after approval, never before).
- Referral rewards for Apple-billed conversions (rewards are Paddle-side
  discounts; Apple subs can't carry them — grant is skipped, documented below).
- Coach-plan IAP; sponsored-seat or household-seat purchases via Apple.
- Apple intro offers / free trials — we already grant a card-free local trial at
  boot (`ensureSubscription`); configuring an Apple trial would double-trial.
- ~~Billing Grace Period disabled~~ — **superseded 2026-07-30:** grace turned
  out to be ENABLED in ASC (a failed sandbox renewal produced
  `DID_FAIL_TO_RENEW.GRACE_PERIOD` → `GRACE_PERIOD_EXPIRED`). Kept ON
  deliberately: the code handles it (status 4 → `active` per Apple's
  keep-access mandate; grace expiry → `past_due`), live-verified in the
  Phase 7 matrix, and it's strictly better for customers/revenue.
- Family Sharing on the products — leave **disabled** (avoids REVOKE fan-out).

---

## Architecture

**Apple is a sibling module, not a `BillingProvider` implementation.** The
interface in `lib/billing/provider.ts` is outbound-heavy (checkout, portal,
plan-change, refunds, seats) — Apple owns all of those natively and exposes none.
Forcing an `AppleBillingProvider` would stub ~10 throwing methods.
`getBillingProvider()` stays Paddle-only; Apple lives in `lib/billing/apple/`
as an inbound-only writer that reuses the canonical row shape.

**Trust model — never verify Apple's JWS locally.** Apple's official server
library leans on Node x509 chain validation that is unreliable in workerd.
Instead: treat every inbound signed payload (webhook notification *and*
client-submitted transaction) as an **untrusted hint**. Parse it unverified,
extract `originalTransactionId`, then fetch authoritative state from the
**App Store Server API** (`GET /inApps/v1/subscriptions/{originalTransactionId}`,
authenticated by our ES256 JWT, over TLS to apple.com) and trust only that
response. A forged POST can only trigger a re-fetch of real state — a no-op.
Standard per-IP rate limiting on the webhook route caps the abuse surface.

**Environment fallback is mandatory, not optional.** App Review purchases run in
the **sandbox environment against the production app**. The Server API client
tries the primary base URL (per `APPLE_IAP_ENV`) and on `4040010`
(transaction not found) retries the other environment. Without this, the
reviewer's own test purchase fails to entitle and we get rejected again.

**User correlation ladder** (parallels the Paddle ladder in
`app/api/webhooks/paddle/route.ts:140-157`):
1. Existing `subscriptions` row by `billing_subscription_ref = originalTransactionId`.
2. `appAccountToken` on the transaction — we set it at purchase time to the
   Supabase user id (Apple requires a UUID; our user ids are UUIDs — zero extra
   mapping tables).
3. On the verify endpoint only: the authenticated caller (`getApiUser`).

**Row mapping** (no new ref columns needed — `billing_*_ref` went
provider-neutral in migration 0104):

| `subscriptions` column | Apple value |
|---|---|
| `billing_provider` (NEW, migration below) | `'apple'` |
| `billing_subscription_ref` | `originalTransactionId` |
| `billing_customer_ref` | `appAccountToken` (= user id) |
| `plan` | `'monthly'` / `'annual'` from product id |
| `plan_tier` | `'base'` / `'plus'` from product id |
| `status` | mapped from Server API status (below) |
| `current_period_ends_at` | `expiresDate` |
| `cancel_at_period_end` / `cancel_at` | `autoRenewStatus === 0` while active → `1` / `expiresDate` |
| `entitlement_lost_at` | same set-once/clear semantics as Paddle (route.ts:196-199) |

**Status map** (Server API `status` int → local enum; grace period is ON in
ASC — live-verified 2026-07-30):

| Apple | Local | Notes |
|---|---|---|
| 1 (active) | `active` | |
| 2 (expired) | `cancelled` | voluntary churn or failed billing retry |
| 3 (billing retry) | `past_due` | access denied, same as Paddle dunning |
| 4 (grace period) | `active` | Apple mandates access retained while it retries; `GRACE_PERIOD_EXPIRED` then lands the sub in 3 → `past_due` |
| 5 (revoked) | `cancelled` | refund/revocation → immediate entitlement loss |

**Provider-conflict policy** (the `UNIQUE(user_id)` row is shared):
- The bootstrap card-free trial row (`lib/subscription.ts:297`
  `INSERT OR IGNORE`) is `provider='paddle'` by column default with NULL refs —
  the Apple sync **may take it over** (that's the normal first-purchase path).
- The Apple sync **refuses** to overwrite a row where `billing_provider='paddle'`
  AND `billing_subscription_ref IS NOT NULL` AND status is access-granting or
  `past_due`/`paused` (a real live Paddle sub) → Sentry alert + skip write, ack
  the event. Manual resolution; the mobile UI prevents this upstream by hiding
  purchase UI from already-covered users.
- Symmetric guard added to `handleSubscriptionUpsert` in the Paddle webhook: a
  live `provider='apple'` row is never overwritten by a Paddle event → Sentry.
- Lapsed/cancelled rows may be taken over in either direction (win-back via the
  other store is legitimate).

**What needs zero changes** (verified): `gateForApp`
(`schemas/domain/subscription.ts:151`), `isEntitledToApp`, `resolvePlanTier`,
the entitlement reaper, household coverage, sponsored seats, engagement-cron
eligibility SQL, `applyCancellationLifecycle` internals — all provider-blind row
readers. The trial-expiry cron (`src/workers/cron/trial-emails.ts`) only touches
`plan='free_trial'` rows, which are never Apple rows.

---

## Phase 0 — Founder paperwork (start TODAY; gates everything; zero code)

Only the ASC Account Holder can do these, and Apple's approvals take days:

- [x] **Paid Applications Agreement** in App Store Connect — SIGNED 2026-07-22.
- [ ] **Banking + tax forms** in App Store Connect (Business → Payments and
  Financial Reports): bank account, W-9/tax interview. Products can be created
  once the agreement is active, but nothing can go on sale (and review may balk)
  until banking/tax clears — do this now, it's the remaining long pole.
- [ ] **Small Business Program** enrollment (after banking/tax is processed)
  → 15% commission. Not retroactive — enroll before first sale.
- [x] **App Store Connect In-App Purchase key** — DONE 2026-07-27. Key ID
  `C2724S9AD6`, issuer `68b7182f-6bfa-46ce-a027-71f619cc64b2`; all three
  `APPLE_IAP_*` secrets set on BOTH main workers (prod + dev) via
  `wrangler secret put`, and the credentials VERIFIED live against the sandbox
  Server API (signed JWT → 404 `4040010` for a fake transaction = auth
  accepted). The .p8 is in ~/Downloads — move it into the password manager;
  it can't be re-downloaded.
- [ ] Reply to the rejection in App Store Connect (draft in Appendix A) so the
  submission thread stays warm while we build.

## Phase 1 — App Store Connect product setup (~1 hour of forms)

- [ ] One subscription group: `Compound` (group display name shown on the
  system manage-subscriptions sheet).
- [ ] Four auto-renewable products, **same prices as web** (decision log #1).
  Product ids (canonical constants in `packages/shared/iap.ts`, Phase 3):
  - `com.makeitcompound.app.base.monthly` — $9.99/mo
  - `com.makeitcompound.app.base.annual` — $99/yr
  - `com.makeitcompound.app.plus.monthly` — $16.99/mo
  - `com.makeitcompound.app.plus.annual` — $169/yr
  - Group ranking: Plus above Base (enables StoreKit-native upgrade/crossgrade).
  - Family Sharing OFF; no intro offers; Billing Grace Period ON (see
    decision log #4 — discovered enabled 2026-07-30, kept).
  - Each product needs localized display name/description + a review screenshot
    (the Plans UI from Phase 4 — screenshot it in the simulator).
- [ ] App Store Server Notifications V2 (**actionable now — deploy done
  2026-07-27**):
  - Production URL → `https://makeitcompound.com/api/webhooks/apple` — the
    route is LIVE (verified: garbage POST → 400, i.e. worker + secrets
    resolving) and the path was added to the Cloudflare **"Webhook Fix" WAF
    skip rule** (2026-07-27; Apple's servers can't solve SBFM challenges —
    same precedent as Sanity 2026-07-14. ANY future webhook path, incl.
    Google's `/api/webhooks/google-play`, must join that skip rule or its
    sender gets challenged).
  - Sandbox URL → leave UNSET for now: dev is behind Cloudflare Access
    (which the WAF skip cannot bypass), notifications are hints only, and
    dev testing works via the verify endpoint alone. Revisit with a CF
    Access service-bypass policy only if sandbox notifications prove useful.
- [ ] Sandbox tester accounts (Users and Access → Sandbox Testers): at least two.

## Phase 2 — Migration ✅ DONE 2026-07-27 (rides the next deploy's migrate step)

`src/db/migrations/0146_apple_iap.sql` (next free number after 0145;
`-- Apply to: compound-core` in the first 5 lines):

```sql
-- Apply to: compound-core
-- Second billing provider (Apple IAP). 'google' pre-declared for Play Billing.
ALTER TABLE subscriptions ADD COLUMN billing_provider TEXT NOT NULL DEFAULT 'paddle'
  CHECK (billing_provider IN ('paddle','apple','google'));
```

No index (all reads are by `user_id`, already unique). No `webhook_events`
change — dedup is already provider-scoped via `UNIQUE(source, payload_hash)`;
Apple rows use `source='apple'`, `payload_hash=notificationUUID` (webhook) or
`verify:<transactionId>` (verify endpoint, no dedup needed but audit-logged).
Mirror the column into `src/db/schema/core.sql` in the same change.

## Phase 3 — Server ✅ DONE 2026-07-27 (shipped dark; secrets not yet set)

> Landed as planned with two deltas: the migration is **0149** (0146–0148 were
> taken by other work — the comp-grants columns landed in 0148, and the Apple
> sync clears them on takeover exactly like the Paddle webhook), and
> `lib/billing/apple/products.ts` is an exact MIRROR of the canonical
> `packages/shared/iap.ts` (brand.ts pattern — the web app can't resolve the
> shared package at runtime; jest guard `iap-sync.test.ts`). Verified: full
> root suite 478/478 green (69 new tests), tsc clean. Spec section added.
> Remaining before Phase 7: set the three `APPLE_IAP_*` secrets (Phase 0 API
> key), create the ASC products (Phase 1), build mobile (Phase 4), web guards
> (Phase 5).

New module `lib/billing/apple/`:

- [ ] `packages/shared/iap.ts` — the four product-id constants + types
  (canonical; mobile imports from `@compound/shared`, server re-exports via
  `lib/billing/apple/products.ts` with `classifyAppleProduct(productId)` →
  `{ plan: "monthly"|"annual", tier: "base"|"plus" } | null` — the
  `classifyPaddlePrice` twin (`lib/billing/providers/paddle.ts:141`). Unknown
  product id → drop + Sentry, mirroring the unknown-price contract.
- [ ] `lib/billing/apple/jwt.ts` — ES256 App Store Connect JWT via WebCrypto
  (`iss` = Issuer ID, `bid` = `com.makeitcompound.app`, `aud`
  = `appstoreconnect-v1`, ~5 min expiry, small in-memory cache).
- [ ] `lib/billing/apple/server-api.ts` — minimal client:
  `getAllSubscriptionStatuses(originalTransactionId)` and
  `getTransactionInfo(transactionId)`, primary base URL from `APPLE_IAP_ENV`,
  automatic other-environment retry on `4040010` (returns which env answered),
  timeouts + bounded retries per the RentCast/home-value client pattern.
- [ ] `lib/billing/apple/notifications.ts` — **unverified** JWS payload decode
  (base64 JSON, no signature check by design): extract `notificationUUID`,
  `notificationType`/`subtype`, `originalTransactionId`, `environment`.
- [ ] `lib/billing/apple/sync.ts` — **`syncAppleSubscription(env, originalTransactionId, opts)`**,
  the single writer of `provider='apple'` rows. Fetch truth from the Server API →
  classify product → map status → correlation ladder → conflict guard → upsert
  `subscriptions` (`ON CONFLICT(user_id) DO UPDATE`, modeled on route.ts:171-216) →
  `entitlement_lost_at` stamping → on transition into non-granting state, run the
  **bundled-access guard** (`isEntitledToApp` with own sub excluded) before Plaid
  revoke + `applyCancellationLifecycle` — exactly the Paddle
  `subscription_deleted` semantics → `invalidateGateCache(env.KV_CACHE, userId)`
  (+ household gate invalidation, matching Paddle) → audit log. **Never calls
  the referral grant** (Paddle-side discounts can't attach to Apple subs;
  explicit comment + pinned test).
- [ ] `app/api/webhooks/apple/route.ts` — POST: parse hint →
  `recordWebhookEvent({source:"apple", payloadHash: notificationUUID, ...})`
  with the same status-aware dedup branch as Paddle (processed/processing
  short-circuit; failed/received reprocess; dead_letter ack + Sentry) →
  `syncAppleSubscription` → `markEventProcessed`/`markEventFailed`. Handles
  Apple's `TEST` notification type (respond 200, log). Per-IP rate limit.
- [ ] `app/api/billing/apple/verify/route.ts` — POST, auth via `getApiUser`
  (default MFA gate; body `{ transactionId }` — we ignore any client-asserted
  payload contents). Calls `syncAppleSubscription` with
  `opts.authenticatedUserId` for the correlation ladder. Returns the fresh
  `BootSubscription` shape so the app can update instantly. Errors via
  `apiError()` with stable codes: `apple_not_configured` (503),
  `transaction_not_found`, `wrong_account` (transaction's appAccountToken
  belongs to a different user), `provider_conflict` (live Paddle sub exists).
- [ ] Paddle webhook symmetric guard in `handleSubscriptionUpsert` (+ the
  payment/deleted handlers): skip + Sentry when the existing row is a live
  `provider='apple'` row.
- [ ] `schemas/env.ts`: `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`,
  `APPLE_IAP_PRIVATE_KEY` (secret, .p8 PEM), `APPLE_IAP_ENV`
  (`z.enum(["sandbox","production"]).optional()`) in `optionalSchema` next to
  the Paddle block (~line 209). All optional — unset ⇒ webhook + verify return
  503 `apple_not_configured` (feature-dark pattern). Main worker only (consumer
  never talks to Apple). wrangler.jsonc: dev block `APPLE_IAP_ENV=sandbox`,
  prod `production`; secrets via `wrangler secret put`.
- [ ] Boot contract: add `billingProvider?: "paddle"|"apple"` to
  `BootSubscription` (`packages/shared/types/subscription.ts:23`) and serialize
  it in `app/api/mobile/boot/route.ts:328-333`. Optional field per the
  mobile-parity rule (old builds degrade gracefully).

## Phase 4 — Mobile ✅ CODE DONE 2026-07-27 (needs a native build on the Mac)

> Landed: `expo-iap@4.7.1` (+ app.json plugin entry), `mobile/lib/iap.ts`
> (verify-THEN-finishTransaction ordering; `transaction_not_found` retry;
> restore = verify every owned SKU; `canPurchaseSubscription` visibility rule
> — iOS-only, hides for coach/sponsored/`householdCovered`/live-paid),
> `PlanPicker` (localized prices, period toggle, Restore, 3.1.2 disclosures),
> Paywall + subscription-settings ("Choose Your Plan" — the App-Review
> discovery surface) + PlusUpsell "View plans →" wiring, `api.billing
> .appleVerify`, stable-code copy in messages.ts, `householdCovered` +
> `subscription.billingProvider` boot fields. Verified: mobile tsc clean,
> vitest 194/194, expo export ok; root suite 479/4770 green.
> **NATIVE BUILD REQUIRED on the Mac before any device testing:** `npm ci`
> sanity → nested-RN removal → `cd ios && pod install` → confirm `grep
> ExpoIap ios/Podfile.lock` hits → bump buildNumber/versionCode to 67 →
> archive per mobile/CLAUDE.md → post-archive `strings … | grep -ci expoiap`
> \> 0. Also: screenshot the PlanPicker in the simulator for the four ASC
> product review-screenshot slots.

Library: **`expo-iap`** (successor to react-native-iap, Expo-native config
plugin, StoreKit 2, also covers Play Billing for the Google phase). After
install: the full `mobile/CLAUDE.md` post-install ritual (npm ci sanity, nested
RN peer removal, `pod install`, Podfile.lock grep, post-archive `strings` check).
Bump build to 67.

- [ ] `mobile/lib/iap.ts` — connection lifecycle, `getSubscriptions(SKUS)`,
  `requestSubscription(sku, { appAccountToken: userId })`, purchase-updated
  listener → `POST /api/billing/apple/verify` → on success
  `finishTransaction` + invalidate the boot query (gate clears in place) →
  errors through `messageForError`. Replay pending/unfinished transactions on
  launch through the same idempotent verify call. `restorePurchases()` →
  verify each restored transaction → boot refetch.
- [ ] `mobile/components/billing/PlanPicker.tsx` — Base/Plus cards with
  **store-localized price strings** (never our hardcoded USD), monthly/annual
  toggle, subscribe CTA, **Restore Purchases** link (3.1.1 requirement),
  auto-renew disclosure + Terms/Privacy links (3.1.2 requirement), skeleton
  while products load, `EmptyState`/`ErrorState` per the loading-state contract.
- [ ] Paywall (`mobile/app/(app)/_layout.tsx`): for consumer `trial_expired` /
  lapsed states render PlanPicker instead of the go-to-website copy. Keep
  current copy for coaches and for `past_due` on a **Paddle** row ("update your
  payment method on the web"); `past_due` on an Apple row → "update payment in
  App Store settings" + manage link.
- [ ] Subscription settings (`mobile/app/(app)/settings/subscription.tsx`):
  branch on `subscription.billingProvider` — `apple` → "Manage in App Store"
  (`Linking.openURL("https://apps.apple.com/account/subscriptions")`);
  `paddle` → current web copy. Plus a **"Choose your plan"** PlanPicker section
  whenever the user has no paid sub (trialing/none) — this is both the organic
  conversion surface and how App Review finds the IAP (their fresh account gets
  the local free trial, so they may never hit the Paywall).
- [ ] `PlusUpsellCard` (`mobile/components/billing/PlusUpsell.tsx`): drop the
  bare `makeitcompound.com` line; CTA routes to the subscription-settings Plans
  section (Base→Plus purchase is a StoreKit crossgrade within the group).
  Web-billed users keep informational copy.
- [ ] Purchase UI visibility rule (single helper): show purchase surfaces only
  when NOT coach, NOT sponsored (`sponsorship.covering`), NOT household-covered,
  and no live Paddle sub. Covered users keep today's read-only screens.
- [ ] Vitest: mock `expo-iap`; snapshot the visibility rule + PlanPicker states.
- [ ] Full verify: `cd mobile && npx tsc --noEmit && npx vitest run && npx expo export --platform ios`.

## Phase 5 — Web guards ✅ DONE 2026-07-27

> `lib/billing/store-billed-guard.ts` (409 `store_billed`, provider-neutral)
> wired into checkout/cancel/resume/portal/change-plan/pause;
> `/app/settings/billing` renders a read-only "Billed Through the Apple App
> Store" card for live store rows and suppresses checkout/portal/cancel/
> change-plan/resume controls; `BILLING_ERRORS.storeBilled` copy added.
> Pinned by `__tests__/lib/billing/store-billed-guard.test.ts`.

- [ ] `app/api/billing/checkout/route.ts` (~line 55): 409 code **`store_billed`**
  when the caller's row is a live Apple (later: Google) sub — the code is named
  provider-neutrally FROM THE START because stable codes are the mobile contract
  and can never be renamed once shipped. Same guard on
  `cancel`/`resume`/`portal`/`change-plan`/`pause` routes (their Paddle calls
  would 4xx anyway on a missing ref — make it a clean stable code instead).
  User-facing copy for it in `lib/errors/messages.ts` ("billed through the app
  store where you subscribed — manage it on your phone").
- [ ] `app/(app)/app/settings/billing/page.tsx`: Apple branch → read-only
  "Billed through the Apple App Store" card (manage on your iPhone: Settings →
  Apple Account → Subscriptions); suppress `CheckoutButtons`,
  `CancelSubscriptionFlow`, `ChangePlanButton`, `ChangeTierButton`,
  `BillingPortalButton`. `needsCheckout` (lines 275-278) gains the provider
  condition.
- [ ] Winback/reactivation flows: no change — the checkout guard only blocks
  while the Apple row is live; an expired Apple sub may re-subscribe on either
  surface.

## Phase 6 — Tests (woven through 3–5; listed for completeness)

Root jest:
- `__tests__/lib/billing/apple/products.test.ts` — classification incl.
  unknown-id drop.
- `__tests__/lib/billing/apple/status-map.test.ts` — full Apple→local table,
  cancel-at-period-end from `autoRenewStatus`, trial mapping.
- `__tests__/lib/billing/apple/sync.test.ts` — correlation ladder, conflict
  guard both directions, entitlement_lost_at set-once/clear, bundled-access
  guard skips teardown, gate-cache invalidation, **referral grant never called**.
- `__tests__/app/api/webhooks/apple.test.ts` — status-aware dedup branches,
  TEST notification, unknown product, env fallback, rate limit.
- `__tests__/app/api/billing/apple-verify.test.ts` — auth, `wrong_account`,
  `provider_conflict`, response shape.
- `__tests__/app/api/webhooks/paddle.test.ts` — extend: live-Apple-row guard.
- `__tests__/security/api-route-auth.test.ts` — verify route registered;
  webhook route exempt-but-rate-limited.
Mobile vitest: PlanPicker states, visibility rule, iap verify flow (mocked).

## Phase 7 — Sandbox verification (1–2 days; sandbox is slow and moody)

- [ ] `POST /inApps/v1/notifications/test` (Server API) → confirm the webhook
  round-trip + `webhook_events` row before any purchase.
- [ ] TestFlight/dev build + sandbox tester: purchase each of the 4 products →
  row correct (provider/plan/tier/status/refs), gate opens, Plus features
  unlock via `resolvePlanTier`.
- [ ] Sandbox renewal (~3–5 min for monthly) → `DID_RENEW` → period end advances.
- [ ] Cancel from the sandbox manage screen → `autoRenewStatus=0` → UI shows
  "Cancels on"; let it expire → `cancelled`, Paywall returns, cancellation
  lifecycle ran, Plaid untouched when household/coach coverage remains.
- [ ] Billing retry: sandbox "interrupted purchase"/failed-payment toggle →
  `past_due` + correct copy.
- [ ] Restore Purchases on a wiped install → entitlement returns.
- [ ] Base→Plus crossgrade → tier flips.
- [ ] Web double-billing guard: Apple-active account → `/api/billing/checkout`
  → 409 `apple_billed`; billing settings shows the App Store card.
- [ ] Founder/admin accounts unaffected (bypasses (1)–(4) untouched).

## Phase 8 — Docs, compliance, resubmission

- [ ] Spec updates in the same change as code: new §Apple IAP in
  `specs/subscriptions-and-billing.md` (single-writer-per-provider, conflict
  policy, status map, referral skip); mirror-map + boot-field rows in
  `specs/mobile-and-api.md`; CLAUDE.md contract bullet + env vars + this file
  in the doc index; `mobile/docs/session-handoff.md`; rewrite the stale
  reader-exemption note in `mobile/docs/app-store-metadata.md`.
- [ ] Compliance sweep: add Apple (App Store billing MoR) to the ISO 27001
  vendor/supplier register + SOC 2 system description alongside Paddle; touch
  `/subprocessors` only if we classify Apple as one (payment MoR, like Paddle).
- [ ] App Review notes for the resubmission: subscriptions now purchasable
  in-app (Settings → Subscription → Choose your plan, or the post-trial
  paywall); existing web subscribers sign in per 3.1.3(b); demo account creds
  (keep the comped account, but note reviewers can also create a fresh account
  → free trial → purchase). Attach the 4 IAPs to the app version.
- [ ] Build 67 → TestFlight → submit, with the ASC reply thread referencing the
  new build.

---

# Part 2 — Google Play Billing

**Runs AFTER the Apple track ships** (except G0, which should ship in the next
Android release regardless). The Android app is live on Play as login-only —
Google explicitly permits consumption-only apps, so there is no fire here; the
goals are (a) removing the steering-copy policy risk immediately, (b) opening
Play as a purchase channel with the same architecture Apple established.

**Fees:** flat **15% for auto-renewable subscriptions from day one, automatic —
no program enrollment needed** (Google dropped subs to 15% for everyone in
2022). Net per plan is identical to the Apple SBP column: Base $8.49/mo,
Plus $14.44/mo, Base $84.15/yr, Plus $143.65/yr.

## What transfers from the Apple build (most of it)

- **Migration: none.** 0146's CHECK already includes `'google'`.
- **Trust model: identical.** Google's webhook (RTDN) is a *hint*; truth comes
  from the Play Developer API (`purchases.subscriptionsv2.get`), authenticated
  server-to-server. No local signature verification of purchase payloads.
- **`lib/billing/google/`** mirrors `lib/billing/apple/` file-for-file:
  `products.ts`, `service-account.ts`, `play-api.ts`, `sync.ts`
  (`syncGoogleSubscription` — sole writer of `provider='google'` rows, same
  conflict guards, same entitlement/lifecycle/gate-cache hooks, same referral
  skip). The SA-JWT → OAuth token dance already exists in the repo — **the FCM
  HTTP v1 client in [lib/notifications/push.ts](../lib/notifications/push.ts)
  does exactly this flow**; extract/mirror it rather than reinventing.
- **Web guards:** already provider-neutral (`store_billed` covers both; the
  billing-settings read-only branch keys off `billing_provider !== 'paddle'`
  with per-store display copy).
- **Mobile:** `expo-iap` covers Play Billing with the same JS surface —
  PlanPicker, `mobile/lib/iap.ts`, the verify round-trip, and the visibility
  rule are shared. Android deltas: purchases need the `offerToken` from
  `subscriptionOfferDetails` passed to the purchase call, and the user
  correlation field is `obfuscatedAccountId` (set to the Supabase user UUID —
  same idea as Apple's `appAccountToken`, comes back from the API as
  `externalAccountIdentifiers.obfuscatedExternalAccountId`).
- **Boot contract:** `billingProvider` union gains `"google"` (already
  optional, old builds unaffected).

## Google-specific differences (the ones that bite)

1. **ACKNOWLEDGE within 3 days or Google auto-refunds and revokes.** Apple has
   no equivalent. Every new subscription purchase must be acknowledged
   (`purchases.subscriptions.acknowledge`) — `syncGoogleSubscription` does it
   server-side immediately after granting entitlement, and treats
   `acknowledgementState` as a first-class field. Missing this = every purchase
   silently refunds itself on day 3. The single most important line of Part 2.
2. **Product model is 3-level:** subscription → base plans → offers. We create
   TWO subscriptions (**final ids `base` and `plus`** — decided 2026-08-01,
   superseding this doc's earlier `compound.*` draft ids; Play Console must
   use exactly these), each with base plans `monthly` + `annual` at
   web-parity prices. Classification key is `(productId, basePlanId)`, not a
   flat product id — `packages/shared/iap.ts` carries the Play catalog
   alongside the Apple SKUs (mirror: `lib/billing/google/products.ts`).
3. **Webhook transport is Cloud Pub/Sub, not a direct POST.** Play publishes
   RTDN events to a GCP Pub/Sub topic; a *push subscription* delivers them to
   `https://makeitcompound.com/api/webhooks/google-play` as JSON with a base64
   `message.data`. Delivery is at-least-once → dedup via `webhook_events`
   (`source='google-play'`, `payload_hash = message.messageId`), same
   status-aware branch as Apple/Paddle. Enable OIDC token auth on the push
   subscription and verify the JWT (standard JWKS, Workers-friendly) to cut
   forged-POST noise; the hint model means forgeries are no-ops regardless.
4. **Status map** (from `subscriptionState` — note two states where Google
   MANDATES the entitlement behavior):

   | Play state | Local | Notes |
   |---|---|---|
   | ACTIVE | `active` | |
   | CANCELED | `active` + `cancel_at_period_end=1` | auto-renew off, paid through `expiryTime` |
   | IN_GRACE_PERIOD | `active` | Google REQUIRES access retained while payment retries |
   | ON_HOLD | `past_due` | Google REQUIRES access revoked during hold |
   | PAUSED | `paused` | disable the pause feature in Play Console v1; mapping reserved |
   | EXPIRED | `cancelled` | |
   | (REVOKED via RTDN) | `cancelled` immediately | refund — entitlement lost now |

   All 13 RTDN notification types are handled identically: trigger a sync,
   never branch business logic on the hint type (log it only).
5. **Testing is track-gated, not tester-account-gated:** license testers (Play
   Console → Setup → License testing) get free purchases + compressed renewals
   (~5 min monthly) + "always declines" test cards (exercises ON_HOLD), but the
   package must be installed via a Play track — use the existing internal
   testing track (the app is already live, so this is trivial).

## Phases

- **G0 — steering-copy hardening: ✅ DONE in tree 2026-07-22 (ship pending).**
  Android copy went Netflix-style — "Subscriptions can't be purchased in the
  app," NO url, no "manage on our website" — via `Platform.OS === "android"`
  branches in `Paywall` (all four gate states + the bold domain line),
  `settings/subscription.tsx`, `PlusUpsellCard` (+ its four call-site bodies,
  both platforms), AND the coach `LapsedSubBanner` in `(coach)/_layout.tsx`,
  which was tappable straight into web billing (the worst offender found in
  triage). iOS copy untouched (interim until Phase 4). Verified tsc + vitest
  182/182 + expo export. **Remaining: ship it** — pure JS, so an EAS Update or
  the next Android build (superseded by real purchase UI in G4). Enforce in
  review: no URL/website mention may enter an Android-visible purchase-context
  string.
- **G1 — founder paperwork (IN PROGRESS 2026-08-01):** Google Payments
  merchant profile in Play Console (bank + tax); a GCP project with a Pub/Sub
  topic (grant `google-play-developer-notifications@system.gserviceaccount.com`
  Publisher on it, paste the topic into Monetization setup); a service
  account linked under Play Console → API access with *View financial data* +
  *Manage orders* permissions (may be the same GCP project as FCM's
  `make-it-compound`) → `wrangler secret put GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
  The billing-permission gate on Monetize → Subscriptions was unlocked
  2026-08-01 by uploading the locally-built versionCode-68 AAB
  (`~/builds/compound-android-68.aab`) to Internal testing.
- **G2 — Play Console products:** the two subscriptions (`base`, `plus`) +
  base plans (`monthly`, `annual`), web-parity prices, RTDN topic wired,
  grace/hold left at defaults, Resubscribe ON, pause feature OFF, no offers
  (a Play free trial would double-stack the local card-free trial), no tags.
- **G3 — server: ✅ DONE 2026-08-01.** `lib/billing/google/` module
  (products/service-account/play-api/sync), `/api/webhooks/google-play`
  (Pub/Sub envelope + OIDC verify + status-aware dedup;
  ack-failure → failed event so redelivery retries the acknowledge),
  `POST /api/billing/google/verify`, acknowledge handling, env vars, the
  Apple sync's conflict guard widened to refuse live Google rows, web
  billing-settings Google card + neutral store-billed copy. Tests mirror the
  Apple suite incl. the acknowledgement tripwire (jest 134 across the
  billing suites). `/api/webhooks/google-play` added to the Cloudflare
  "Webhook Fix" WAF skip rule the same day.
- **G4 — mobile: ✅ DONE 2026-08-01.** Android purchase path through the
  shared PlanPicker (offerToken plumbing via `subscriptionOffers`,
  `obfuscatedAccountId` = user id, unified `purchase.purchaseToken` → verify),
  G0 copy replaced by real purchase UI on the Paywall + subscription
  settings, policy-mandatory "Manage in Google Play" affordance
  (settings + past_due Paywall), PlusUpsell "View plans →" enabled on
  Android. Paddle-billed rows on Android KEEP the URL-free read-only copy.
  Pure JS — ships to installed build-68 Androids via EAS Update (expo-iap's
  native module + BILLING permission are already in the build-68 AAB).
- **G5 — verification (~1 day):** license-tester matrix per the Phase 7 shape
  (purchase ×4, renewal, cancel, decline→ON_HOLD, restore, crossgrade, web
  `store_billed` guard).
- **G6 — docs/specs sweep:** same files as Phase 8 plus the Play listing's
  review notes; Data Safety form unchanged (payments are Google-handled).

| Phase | Effort | Blocked by |
|---|---|---|
| G0 | ~1h + next Android build | — (do now) |
| G1 | founder ~1h + Google processing | — |
| G2 | ~1h | G1 |
| G3 | 2–3 days | Apple Phase 3 shipped (template) |
| G4 | ~1 day | G2, G3 |
| G5 | ~1 day | G2–G4 |
| G6 | ~0.5 day | all |

---

## Decision log (defaults chosen; flag to founder before Phase 1)

1. **Price parity with web** — same 4 price points. Net ~50¢–$1.20/sub/mo less
   than Paddle at SBP 15%; unit economics still clear the Plaid cost model.
2. **Small Business Program: enroll** (do not launch IAP at 30%).
3. **No Apple free trial / intro offers** — local card-free trial already exists.
4. **Family Sharing off; Billing Grace Period ON** (planned off for v1
   simplicity, but Phase 7 testing on 2026-07-30 revealed it enabled in ASC;
   kept deliberately — the status map handles it, live-verified, and grace is
   strictly better for customers/revenue). Family
   Sharing stays off PERMANENTLY unless product demands it: (a) Apple never
   lets you disable it once enabled on a published sub; (b) it grants up to 6
   family members (beyond the Compound household) full access + their own
   Plaid cost against one payment; (c) it's iOS-only, so it can't cover the
   mixed iPhone/Android couple; (d) the app-level household coverage in
   `gateForApp` already solves families provider-blind — one partner subscribes
   anywhere, invites the other, done. Google has no subscription family
   sharing at all (Play Family Library excludes IAP/subs) — nothing to decide
   there. Defensive code: the Apple sync checks `inAppOwnershipType` and
   Sentry-flags an unexpected `FAMILY_SHARED` instead of entitling it.
5. **Referral rewards skipped for Apple-billed subs** — spec-documented
   limitation, revisit only if Apple-billed share grows.
6. **Hand-rolled, no RevenueCat** — Server-API-as-truth pattern instead of
   local JWS verification.
7. **Coach plans stay web-only** — B2B; revisit only if Apple pushes back.
8. Post-launch follow-ups (not v1): US link-out button next to IAP; Google Play
   Billing (**now planned in Part 2 above**; G0 copy-hardening is immediate);
   provider split on the admin dashboard; store-aware net-revenue denominator
   in `lib/plaid/cost-model.ts` / `NET_REVENUE_PER_SUB_USD`.

## Effort & sequence

| Phase | Effort | Blocked by |
|---|---|---|
| 0 Paperwork | founder, ~1h forms + **days of Apple latency** | — (start now) |
| 1 ASC products | ~1h | 0 (paid agreement) |
| 2 Migration | ~30m | — |
| 3 Server | 3–4 days | 2 (and 0/1 for live creds; buildable against sandbox mocks first) |
| 4 Mobile | ~2 days | 3 (verify endpoint), 1 (product ids) |
| 5 Web guards | ~0.5 day | 2 |
| 6 Tests | woven into 3–5 | — |
| 7 Sandbox verify | 1–2 days | 1, 3, 4 |
| 8 Docs + resubmit | ~0.5 day + review latency | all |

Critical path: Phase 0's agreement approval and the App Review cycle. Realistic
wall-clock: **~2–3 weeks rejection → approved**, with dev work ~1–1.5 weeks
inside it.

---

## Appendix A — App Store Connect reply draft (send during Phase 0)

> Thank you for the review. We are updating the app so that the Compound
> subscription (both tiers, monthly and annual) is available for purchase in
> the app using In-App Purchase via auto-renewable subscriptions, with a
> Restore Purchases option. Existing customers who subscribed on our website
> will continue to be able to sign in and access their subscription in
> accordance with guideline 3.1.3(b), and the same plans will be purchasable
> in-app at the same prices. We will resubmit a new build with the In-App
> Purchases attached to this app version shortly.

(Deliberately no argument for an exemption — the fastest route to approval is
compliance plus a clear statement of it.)
