# Vendor Risk Register

**Document:** SOC2-03 | **Companion to:** ISMS-07 Supplier Security Register, SOC 2 CC9.2 (vendor risk management)
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually per vendor, and on onboarding/offboarding any vendor.

---

## 1. Purpose & relationship to existing documents

This register is the **SOC 2 vendor-risk artifact**: one row per third party that
touches Compound's data, what data it sees, its own compliance posture, and how
its offboarding is handled. It is a companion to — not a replacement for — the
existing ISO 27001 artifacts, which it deliberately does **not** duplicate:

- **[ISMS-07 Supplier Security Register](../iso27001/07-supplier-security-register.md)** — the
  ISO A.5.19–A.5.23 register (selection, DPA, onboarding, review log). This SOC 2
  register adds the fields an auditor asks for that ISMS-07 omits: **data-flow
  direction, cited trust-page URLs, sub-processor chains, and
  termination/offboarding data handling**.
- **[RoPA §4](../iso27001/06-records-of-processing-activities.md)** — the authoritative
  GDPR Art. 30 sub-processor list; the row set here must stay in sync with it.
- **[Data Classification Scheme](../iso27001/05-data-classification.md)** — the sensitivity
  tiers referenced in the "Sensitivity tier" column below are that document's
  levels (Secret / Confidential-Financial / Confidential-PII /
  Confidential-Sensitive / Confidential / Internal / Public). This register does
  **not** re-derive a parallel classification scheme.
- **[Access Control Policy](../iso27001/08-access-control-policy.md)** and
  **[Information Security Policy §5.9](../iso27001/00-information-security-policy.md)** —
  the governing policies; §5.9 references vendor assessment and now points here.
- **Public sub-processor page** —
  [app/(main)/subprocessors/page.tsx](../../app/(main)/subprocessors/page.tsx).

> **On the "field-level encryption scope-decision table":** the SOC 2 prep brief
> asked this register to cross-reference a *field-level encryption scope-decision
> table* for the sensitivity tiering. **That standalone table does not yet exist.**
> The closest existing artifacts are the [Data Classification Scheme §2](../iso27001/05-data-classification.md)
> (encryption domains as concrete labels) and [specs/security.md](../../specs/security.md)
> (the list of field-encrypted columns). This register references those instead;
> **building the named scope-decision table is tracked as a gap** (§4, G-9).

**Verification basis:** the vendor list below was confirmed on 2026-07-01 by
grepping the codebase for API keys, SDK imports, and webhook configs
(`schemas/env.ts`, `wrangler.jsonc`, `wrangler.consumer.jsonc`, `lib/`), **not**
from memory. Every compliance-certification claim is tied to the vendor's own
published trust/security page; where a posture could not be confirmed from a
published page it is marked **"unconfirmed — needs verification"** rather than
guessed. Certifications are point-in-time and subject to change on the vendor's
side; re-verify at each annual review.

---

## 2. Vendor risk register — active vendors

Column key — **Flow:** `→` Compound sends to vendor · `←` vendor sends to Compound · `↔` both.

### 2.1 Cloudflare, Inc.
| Field | Detail |
|---|---|
| **Service** | Hosting & entire runtime: Workers, D1 (6 databases), KV, R2, Queues, Durable Objects, Vectorize, Workers AI (open models — gpt-oss-120b / Gemma / Qwen), AI Gateway, Turnstile (CAPTCHA), WAF/DDoS. |
| **Data accessed** | **All application data at rest and in transit** — encrypted Plaid tokens, transactions, balances, budgets, coach session notes (all field-encrypted before storage), auth/session metadata, request IPs & user-agents, audit log. Turnstile sees challenge-solve signals; Workers AI sees prompt payloads (transaction/budget text) for in-network inference. |
| **Flow** | ↔ (it *is* the platform) |
| **Sensitivity tier** | **Secret + Confidential-Financial + Confidential-PII + Confidential-Sensitive** — the highest-tier vendor; holds the encrypted forms of every protected field ([Data Classification §2](../iso27001/05-data-classification.md)). |
| **Compliance posture** | SOC 2 Type II, ISO 27001, ISO 27701, ISO 27018, PCI DSS, and more per the Cloudflare Trust Hub: <https://www.cloudflare.com/trust-hub/compliance-resources/>. **Verified from published trust hub.** |
| **DPA** | In place (Cloudflare DPA, GDPR Art. 28). |
| **Sub-processors** | Published list: <https://www.cloudflare.com/gdpr/subprocessors/> (includes their own infra/support providers). Knowable and maintained by Cloudflare. |
| **Offboarding / termination** | Data export via wrangler (D1 SQL dump, R2 objects, KV bulk export); on termination, delete D1/R2/KV namespaces. No third-party lock-in beyond the platform itself. This is the DR/portability path in [13-business-continuity-and-dr-plan.md](../iso27001/13-business-continuity-and-dr-plan.md). |
| **Last reviewed** | 2026-07-01 |

### 2.2 Supabase, Inc.
| Field | Detail |
|---|---|
| **Service** | Authentication / identity — magic-link (OTP) sign-in + TOTP MFA. Native CAPTCHA enabled (Turnstile-gated). |
| **Data accessed** | Email, auth identifiers (user id), session metadata, TOTP factor. No financial data. |
| **Flow** | ↔ |
| **Sensitivity tier** | **Confidential-PII** (email, auth identifiers). |
| **Compliance posture** | SOC 2 Type II; HIPAA available on higher tiers. Security page: <https://supabase.com/security>; trust report via <https://supabase.com/security> → Trust Center. **SOC 2 Type II verified from published security page; ISO 27001 not claimed there — mark unconfirmed.** |
| **DPA** | In place. |
| **Sub-processors** | Supabase runs on AWS; sub-processor list at <https://supabase.com/legal/subprocessors>. |
| **Offboarding / termination** | User records exportable via Supabase Admin API; on termination, delete the Supabase project (auth users purged). Compound's own copy of profile data lives in D1, so auth teardown does not lose app data. |
| **Last reviewed** | 2026-07-01 |

### 2.3 Plaid Inc.
| Field | Detail |
|---|---|
| **Service** | Bank connectivity — Link, `transactions` product, balances, recurring-streams, investments-holdings (Plus tier). |
| **Data accessed** | **Bank account connections, account balances, transaction history, account masks, institution identity, investment holdings.** Compound requests only the `transactions` product at Link time (no `identity`/`liabilities` by default — enforced in `lib/plaid.ts`). Plaid access tokens + item IDs + account masks are **field-encrypted at rest** before storage in Compound. |
| **Flow** | ↔ (Compound sends the public-token exchange + webhook acks; Plaid sends bank data) |
| **Sensitivity tier** | **Confidential-Financial + Secret** (access tokens are Secret; the bank data is Confidential-Financial) — highest-sensitivity financial vendor. |
| **Compliance posture** | SOC 2 Type II, ISO 27001, and adheres to financial-data regulatory frameworks. Security/legal hub: <https://plaid.com/legal/> and <https://plaid.com/safety/>. **Verified from published pages.** |
| **DPA** | In place (Plaid End User Services Agreement + Developer Policy + DPA). |
| **Sub-processors** | Plaid publishes sub-processors in its legal hub (<https://plaid.com/legal/>). |
| **Offboarding / termination** | Item disconnect (`/item/remove`) revokes tokens; Compound deletes the encrypted token + all synced transactions on account deletion or disconnect (24-mo hot then archived — RoPA §2). On vendor termination, all Items are removable via API. |
| **Last reviewed** | 2026-07-01 |

### 2.4 Paddle.com Market Limited
| Field | Detail |
|---|---|
| **Service** | **Merchant of Record** — consumer + coach billing, checkout overlay, Retain/ProfitWell engagement. Sole payment provider (Stripe removed 2026-06-16). |
| **Data accessed** | Billing email, subscription/plan metadata, payment-method & transaction metadata. **Card numbers are handled entirely by Paddle and never reach Compound's servers** — Paddle is the *controller* for payment-instrument data (RoPA §1). |
| **Flow** | ↔ (Compound sends checkout/customer refs; Paddle sends webhooks → `/api/webhooks/paddle`, the single writer of subscription rows) |
| **Sensitivity tier** | **Confidential-PII** (billing email) + **Confidential** (subscription refs). Card data is out of Compound's scope entirely (MoR model). |
| **Compliance posture** | PCI DSS Level 1 (as MoR handling card data), SOC 2, GDPR. Trust/privacy: <https://www.paddle.com/legal/privacy> and <https://www.paddle.com/legal>. **PCI DSS + SOC 2 per published legal/trust pages — verify current SOC 2 Type II report at review time.** |
| **DPA** | In place (Paddle DPA; MoR relationship also carries seller-of-record tax obligations). |
| **Sub-processors** | Paddle uses payment-network + fraud sub-processors; list in its legal hub. |
| **Offboarding / termination** | Subscriptions cancellable via API; Paddle retains invoices per tax-law retention (legal basis, RoPA §2). Since 2026-07-01 this retention is also a first-class `retained` entry (with rationale) in the user-data registry ([lib/lifecycle/user-data-registry.ts](../../lib/lifecycle/user-data-registry.ts)), so account deletion documents rather than silently skips it — deletion cancels live subscriptions and erases Compound's D1-side billing refs; erasure of Paddle's own copy goes through Paddle under its DPA. On termination, customer/subscription data exportable; Compound's own `subscriptions` table is the operational copy. The Paddle provider is **live and verified in production** (2026-07-07; historical cutover findings: [docs/billing-provider-paddle-findings.md](../../docs/billing-provider-paddle-findings.md)). |
| **Last reviewed** | 2026-07-01 |

### 2.5 Resend (Plus Five Five, Inc.)
| Field | Detail |
|---|---|
| **Service** | Transactional email delivery (both workers) **and** marketing audience/broadcasts (consolidated onto Resend 2026-06-23, replacing ConvertKit). |
| **Data accessed** | Recipient email address, email subject/body content (may reference financial context, e.g. budget-threshold alert copy), delivery/engagement events (open/click). Contact properties: `audience` (consumer/coach), `signup_source`, newsletter/product-update topic membership. **No financial account data or amounts synced as structured fields** — only whatever appears in rendered email copy. |
| **Flow** | ↔ (Compound sends email + contact ops; Resend sends delivery webhooks → `/api/webhooks/resend`) |
| **Sensitivity tier** | **Confidential-PII** (recipient email + email content). |
| **Compliance posture** | SOC 2 Type II per Resend's security/trust page: <https://resend.com/legal/security> (trust center at <https://trust.resend.com>). **SOC 2 Type II per published trust center — verify current.** |
| **DPA** | In place (<https://resend.com/legal/dpa>). |
| **Sub-processors** | Resend runs delivery infra (e.g. AWS SES underneath historically) + storage; sub-processor list in its legal hub. |
| **Offboarding / termination** | Contacts deletable via API; on termination, remove contacts + revoke both API keys (transactional `RESEND_API_KEY` + full-access `RESEND_MARKETING_API_KEY`). Marketing membership is reconstructable from Compound's own `notification_preferences`. |
| **Last reviewed** | 2026-07-01 |

### 2.6 Functional Software, Inc. (Sentry)
| Field | Detail |
|---|---|
| **Service** | Error / performance monitoring (`@sentry/nextjs` / `@sentry/cloudflare`). |
| **Data accessed** | Diagnostic events: stack traces, request context, and **may include user id + IP**. Sensitive fields are **scrubbed** before send (`lib/log.ts` scrubbing + Sentry `beforeSend`); the `isAbsoluteUrl` browser noise is filtered via `ignoreErrors` (cost control, not privacy). No financial values or tokens should reach Sentry — scrubbing is the control. |
| **Flow** | → (Compound sends diagnostic events) |
| **Sensitivity tier** | **Confidential-PII** (user id / IP if not scrubbed) — treated Medium-criticality; the scrubbing config is the boundary that keeps financial data out. |
| **Compliance posture** | SOC 2 Type II, ISO 27001. Trust/security: <https://sentry.io/security/> (trust center at <https://security.sentry.io>). **Verified from published security page.** |
| **DPA** | In place (<https://sentry.io/legal/dpa/>). |
| **Sub-processors** | Sentry publishes sub-processors at <https://sentry.io/legal/subprocessors/>. |
| **Offboarding / termination** | Events age out per Sentry retention (RoPA §2); on termination, delete the Sentry project + remove the DSN. No irreplaceable data (diagnostic only). |
| **Last reviewed** | 2026-07-01 |

### 2.7 Google LLC / Firebase Cloud Messaging (FCM)
| Field | Detail |
|---|---|
| **Service** | **Native + web push notification delivery** — FCM HTTP v1 (Android + iOS-via-APNs-proxy), driven by `lib/notifications/push.ts` + the winback push complement. Firebase project `make-it-compound`. **This is Firebase/FCM only — NOT Google Calendar (that integration is not built; see §3).** |
| **Data accessed** | Device push tokens, and the **notification `title` + `body`** — which for budget-threshold / anomaly alerts can contain financial context (category names, amounts). FCM relays the payload to the device. |
| **Flow** | → (Compound sends push payloads to FCM) |
| **Sensitivity tier** | **Confidential-Financial** (alert copy may carry amounts) + **Confidential-PII** (device token linkable to a user). **Not currently on the RoPA §4 / public sub-processor list — flagged G-3.** |
| **Compliance posture** | Google Cloud / Firebase: SOC 2 Type II, SOC 3, ISO 27001/27017/27018, PCI DSS. Trust: <https://cloud.google.com/security/compliance> and <https://firebase.google.com/support/privacy>. **Verified from published Google Cloud compliance page.** |
| **DPA** | Google Cloud/Firebase DPA (<https://cloud.google.com/terms/data-processing-addendum>) — **needs to be confirmed accepted for this project (G-3).** |
| **Sub-processors** | Google Cloud sub-processor list: <https://cloud.google.com/terms/subprocessors>. |
| **Offboarding / termination** | Device tokens deletable from Compound's `device_tokens` table; on termination, delete the Firebase project + remove `FCM_SERVICE_ACCOUNT_JSON` from both workers. |
| **Last reviewed** | 2026-07-01 |

### 2.8 RentCast
| Field | Detail |
|---|---|
| **Service** | AVM (automated property valuation) for net-worth home-value tracking. Provider-abstracted (`lib/home-value`); RentCast is the sole current impl. Ships behind `HOME_VALUE_ENABLED` + Plus-tier gate. |
| **Data accessed** | **Property street address only**, and only for users who opt in to home-value tracking. The address is field-encrypted at rest in Compound (`home_value_address` encryption domain). No other PII, no financial data. |
| **Flow** | ↔ (Compound sends address; RentCast returns an estimate) |
| **Sensitivity tier** | **Confidential-PII** (street address, opt-in) — Low criticality (single opt-in field). |
| **Compliance posture** | Self-serve API vendor; **no SOC 2 / ISO published trust page found — mark "unconfirmed — needs verification" (G-4).** Privacy policy: <https://www.rentcast.io/privacy-policy>. Posture reviewed as a documented security-page review per ISMS-07 §2.1. |
| **DPA** | ToS-based; a formal DPA is **warranted given PII (address) is shared — flagged G-4.** |
| **Sub-processors** | Not published / not knowable from a public list. |
| **Offboarding / termination** | Stateless per-lookup; RentCast retains no Compound-owned dataset. On termination, remove `RENTCAST_API_KEY`; the abstraction (`getHomeValueProvider()`) allows swapping to ATTOM/Zillow. |
| **Last reviewed** | 2026-07-01 |

### 2.9 Sanity AS
| Field | Detail |
|---|---|
| **Service** | Marketing CMS — blog, marketing/resources content. Studio at `/studio` (dev-only). |
| **Data accessed** | **Published marketing content only.** Confirmed: coach application data and testimonials are **not** stored in Sanity — coach applications flow through the app's own D1 tables (`submitCoachApplication`), not the CMS. No customer financial or PII data. |
| **Flow** | ← (Compound reads published content; content authored in Sanity) |
| **Sensitivity tier** | **Public** (marketing content). |
| **Compliance posture** | SOC 2 Type II per Sanity's trust/security page: <https://www.sanity.io/trust> (privacy: <https://www.sanity.io/legal/privacy>). **SOC 2 per published trust page — verify current.** |
| **DPA** | In place (<https://www.sanity.io/legal/dpa>). |
| **Sub-processors** | Sanity publishes sub-processors in its trust center. |
| **Offboarding / termination** | Content exportable via Sanity CLI dataset export; on termination, export dataset + revoke `SANITY_API_TOKEN`. No customer data at risk (public content only). |
| **Last reviewed** | 2026-07-01 |

### 2.10 Financial Modeling Prep (FMP) + Yahoo Finance
| Field | Detail |
|---|---|
| **Service** | Market data for investment projection cards. **Primary source: Yahoo Finance** public JSON endpoints (no key); **fallback: FMP** `/stable/profile` for symbol metadata (`lib/funds/fmp.ts`, `lib/funds/intelligence.ts`). |
| **Data accessed** | **Outbound: ticker symbols / search queries only.** No user PII, no account data, no financial *account* data — only public-security lookups (e.g. "VOO", "AAPL"). Neither vendor receives who is asking. |
| **Flow** | ↔ (Compound sends a symbol; vendor returns public market data) |
| **Sensitivity tier** | **Public / Internal** — no customer data leaves Compound; not a personal-data processor. |
| **Compliance posture** | FMP: self-serve market-data API — **no SOC 2/ISO trust page found; "unconfirmed" but low-risk (no customer data shared).** Yahoo Finance: unofficial public JSON endpoints (no formal agreement). **Both flagged G-5 (unmanaged data-source dependency, low sensitivity).** |
| **DPA** | **Not applicable** — no personal data is shared with either. |
| **Sub-processors** | N/A (no Compound data held). |
| **Offboarding / termination** | Stateless; remove `FMP_API_KEY`. Yahoo failure degrades to "data unavailable" in the projection card (graceful). Neither holds any Compound-owned data. |
| **Last reviewed** | 2026-07-01 |

### 2.11 Calendly
| Field | Detail |
|---|---|
| **Service** | Booking — embedded scheduling widget on marketing pages; coach booking URLs (`NEXT_PUBLIC_CALENDLY_URL`, coach-entered booking links which may be Calendly/Cal.com/other). |
| **Data accessed** | Whatever a visitor enters into the embedded Calendly widget (name, email, meeting time) — captured **by Calendly directly**, not relayed through Compound's backend. Sets a `_calendly_session` cookie (disclosed in the Cookie Policy). Coach booking URLs are just outbound links Compound stores as strings. |
| **Flow** | → (visitor → Calendly directly; Compound only embeds/links) |
| **Sensitivity tier** | **Confidential-PII** (booking name/email captured client-side by Calendly). Low criticality — no Compound-held customer data is sent server-side. |
| **Compliance posture** | Calendly: SOC 2 Type II, ISO 27001, GDPR. Trust: <https://calendly.com/security> / <https://calendly.com/legal>. **SOC 2 + ISO per published security page — verify current.** |
| **DPA** | Standard Calendly DPA where the widget collects EU visitor data. Because collection is client-side into Calendly's own tenant, Compound's exposure is limited — **but the vendor is currently absent from the RoPA §4 / public sub-processor list; flagged G-6.** |
| **Sub-processors** | Published in Calendly's trust center. |
| **Offboarding / termination** | Data lives in Calendly's own tenant, not Compound's; remove the embed + `NEXT_PUBLIC_CALENDLY_URL`. Superseded if the native Google Calendar integration ever ships (not built — §3). |
| **Last reviewed** | 2026-07-01 |

### 2.12 HubSpot, Inc.
| Field | Detail |
|---|---|
| **Service** | Live-chat widget (HubSpot Conversations) on the public **marketing site only** — homepage, `/pricing`, `/contact`, `/for-coaches` (`components/marketing/HubSpotChat.tsx`, portal on the na2 hublet). Deliberately **never mounted inside the authenticated app** — chat inside `/app` would link app identities to HubSpot contacts and require a fresh privacy review. |
| **Data accessed** | Chat messages a visitor sends, name/email **if the visitor volunteers them in chat**, visitor cookie identifiers (`hubspotutk`, `messagesUtk`, analytics cookies — disclosed in the Cookie Policy), and page-visit context on the mounted pages. Collection is client-side into HubSpot's own tenant; **no app or financial data flows to HubSpot** and Compound's backend relays nothing. |
| **Flow** | → (visitor → HubSpot directly via the embedded widget; Compound only embeds the loader script) |
| **Sensitivity tier** | **Confidential-PII** (visitor-volunteered contact details + chat content). Low criticality — no Compound-held customer data is shared. |
| **Compliance posture** | SOC 2 Type II, ISO 27001 per HubSpot's trust page: <https://trust.hubspot.com/>. **Asserted from published trust page — obtain the current report during the annual review (G-10 pattern).** |
| **DPA** | HubSpot DPA (<https://legal.hubspot.com/dpa>) — incorporated into its customer terms. |
| **Sub-processors** | Published in HubSpot's trust center / legal hub. |
| **Offboarding / termination** | Chat data lives in HubSpot's tenant, not Compound's. To remove: unset `NEXT_PUBLIC_HUBSPOT_PORTAL_ID` (widget renders nothing) and delete the CSP host entries; export/delete conversations via HubSpot before account closure. |
| **Last reviewed** | 2026-07-13 |

### 2.13 Apple Inc. (App Store billing — StoreKit IAP)
| Field | Detail |
|---|---|
| **Service** | Second billing provider (**live 2026-08-01**): auto-renewable consumer subscriptions purchased in the iOS app. Apple is the Merchant of Record for those purchases; coach plans stay Paddle/web-only. |
| **Data accessed** | Store transaction/subscription metadata (transaction ids, product ids, expiry, renewal status) + the `appAccountToken` we stamp (Compound user UUID). **Payment instruments are handled entirely by Apple and never reach Compound's servers.** |
| **Flow** | ↔ (App Store Server Notifications V2 → `/api/webhooks/apple`; Compound fetches authoritative state from the App Store Server API — ES256-authenticated. `syncAppleSubscription` is the single writer of `billing_provider='apple'` rows.) |
| **Sensitivity tier** | **Confidential** (subscription refs + user-linking token). Card data out of scope entirely (MoR model). |
| **Compliance posture** | Apple ISO 27001/27018 certifications per its enterprise trust documentation; PCI-DSS obligations sit with Apple as MoR. **Asserted from published materials — revisit at annual review.** |
| **DPA** | Governed by the Apple Developer Program License Agreement + Paid Applications Agreement (signed 2026-07-22). |
| **Sub-processors** | Payment networks per Apple's own disclosures. |
| **Offboarding / termination** | Subscriptions are user-cancellable in the App Store; removing the products from sale stops new billing. Compound's `subscriptions` table is the operational copy; Apple retains its own transaction records under its agreements. |
| **Last reviewed** | 2026-08-01 |

### 2.14 Google LLC (Google Play billing)
| Field | Detail |
|---|---|
| **Service** | Third billing provider (integration in tree 2026-08-01; **dark until Play Console setup completes**): auto-renewable consumer subscriptions purchased in the Android app. Google is the Merchant of Record. (Distinct from §2.7 FCM — different Google service, different data.) |
| **Data accessed** | Purchase tokens + subscription state (product/base-plan ids, expiry, acknowledgement state) + the `obfuscatedExternalAccountId` we stamp (Compound user UUID). **Payment instruments are handled entirely by Google and never reach Compound's servers.** |
| **Flow** | ↔ (RTDN via Cloud Pub/Sub push → `/api/webhooks/google-play`, OIDC-verified; Compound fetches authoritative state from the Play Developer API via a least-privilege service account and acknowledges purchases server-side. `syncGoogleSubscription` is the single writer of `billing_provider='google'` rows.) |
| **Sensitivity tier** | **Confidential** (purchase tokens + user-linking id). Card data out of scope entirely (MoR model). |
| **Compliance posture** | Google Cloud ISO 27001, SOC 2/3 per <https://cloud.google.com/security/compliance>; PCI-DSS obligations sit with Google as MoR. **Asserted from published materials — revisit at annual review.** |
| **DPA** | Governed by the Google Play Developer Distribution Agreement; Play Console API access under Google APIs ToS. |
| **Sub-processors** | Payment networks per Google's own disclosures. |
| **Offboarding / termination** | Subscriptions are user-cancellable in Play; removing the products stops new billing. Service-account key revocable in GCP IAM (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret deleted → feature dark). Compound's `subscriptions` table is the operational copy. |
| **Last reviewed** | 2026-08-01 |

---

## 3. Vendors NOT in use — legacy, removed, or never integrated

Confirmed by grep on 2026-07-01. Listed so the auditor sees they were assessed
and excluded, and so any **live-credential remnant** is flagged for revocation
(revocation itself is out of scope for this document — see §4).

| Vendor | Status | Evidence | Action |
|---|---|---|---|
| **Stripe** | **Removed 2026-06-16.** Paddle is sole provider. Only *defensive* references remain: `getBillingProvider()` **throws** on `BILLING_PROVIDER=stripe` (fails loud). No Stripe SDK, no `STRIPE_*` env var, no live key in `schemas/env.ts`/wrangler. | `lib/billing/index.ts:28`, `schemas/env.ts` (no Stripe key), grep found only comments + the throw + a CI Stripe-key grep-gate. | **G-1: confirm no Stripe API key remains in any Worker secret store** (grep shows none in code, but Worker *secrets* are set out-of-band and can't be grepped from the repo — verify via `wrangler secret list` on both workers). |
| **ConvertKit** | **Removed 2026-06-23**, consolidated onto Resend. `lib/convertkit.ts` **deleted**; no `CONVERTKIT_*`/`CK_*` env var remains. | `lib/marketing/audience.ts:2` ("replaces lib/convertkit.ts"); file absent; no env var. | **G-2: confirm no ConvertKit API key remains in Worker secrets** (same out-of-band caveat as Stripe). |
| **Teachable** | **Removed.** Courses no longer offered; the Teachable sub-processor was removed from the Privacy Policy, Cookie Policy, and Disclaimer (`lib/legal/versions.ts`). Only stale narrative comments remain (migration 0102). No env var, no integration. | `lib/legal/versions.ts:47`; no `TEACHABLE_*` env var. | None beyond confirming no live Teachable API credential exists (none in code). Stale comment in `0102_coach_assignments.sql` is cosmetic. |
| **Lemon Squeezy** | **Never integrated** (ruled out pre-Paddle). | Grep: zero hits anywhere. | None — confirmed clean, nothing configured. |
| **Postmark** | **Never adopted.** Resend is the sole email vendor. | Grep hits only in an archived audit doc + an old audit-log schema comment; no `POSTMARK_*` env var, no SDK. | None — confirmed clean. |
| **Anthropic** | **NOT a live data processor.** Despite the SOC 2 prep brief listing Anthropic as a production AI vendor, **no Anthropic API key, SDK, or live call exists.** All production AI runs **in-network on Cloudflare Workers AI** (open models: gpt-oss-120b / Gemma / Qwen via `env.AI.run()`). The `"anthropic"` value in `AIProvider` (`lib/ai/gateway.ts`) is a type-union option exercised **only in a unit test** (`__tests__/lib/ai/gateway.test.ts`); no production caller passes it. | `lib/ai/models.ts:1-2` ("no third-party key"); `docs/ai-usage.md:23`; grep: no `ANTHROPIC_API_KEY`; the only `aiGatewayFetch("anthropic", …)` calls are in tests. | **G-7: correct the SOC 2 prep assumption** — do NOT add an Anthropic row presenting it as a live processor. If Anthropic (or any keyed external AI) is adopted later, it becomes a Confidential-Financial processor (prompts carry transaction/budget text) and must be added then with a DPA/DPA-equivalent. |
| **Embroker** | **Not a data processor / not integrated.** Insurance carrier; no code, no API, no data flow. Would only receive incident data during a claim. | Grep: zero hits. | None for this register. Note in the incident-response plan that a claim may disclose incident data to the insurer (business relationship, not a processing integration). |
| **Google Calendar** | **Not built.** The only Google integration is **Firebase/FCM push** (§2.7). The native calendar integration described in the brief ("once it ships") does not exist — no `googleapis` calendar SDK, no OAuth token storage, no calendar scopes. | Grep: Google hits are all `fcm.googleapis.com` / `oauth2.googleapis.com` (FCM auth) — no calendar API. `0102` migration comment confirms curriculum is out of scope. | None now. **When the calendar integration ships**, add a Google Calendar row (OAuth tokens = Secret; event titles may contain client names = Confidential-PII) and re-evaluate whether it supersedes Calendly (§2.11). |

---

## 4. Gaps and action items

The register above is necessary but not sufficient; **these are the items an
auditor will expect to see tracked.** Each has a concrete next step. Remediation
(rotating keys, requesting DPAs, editing other docs' vendor lists) is **out of
scope for this document** — these become their own follow-up work.

| # | Gap | Sensitivity | Action item |
|---|---|---|---|
| **G-1** | Stripe removed from code, but Worker **secrets are set out-of-band** and can't be grepped — a live `STRIPE_*` secret could still exist on either worker. | Secret (a live payment key) | Run `wrangler secret list` on the main **and** consumer workers (dev + prod); delete any `STRIPE_*` secret found. |
| **G-2** | Same for **ConvertKit** — module deleted, but a `CONVERTKIT_*` secret may persist in the Worker secret store. | Secret | `wrangler secret list` on the main worker; delete any ConvertKit key. |
| **G-3** | **Firebase/FCM (Google)** is a live processor carrying financial-alert copy + device tokens but is **absent from the RoPA §4 and the public sub-processor page**, and the Google Cloud DPA acceptance for this project is unconfirmed. | Confidential-Financial + PII | Add Google/Firebase to [RoPA §4](../iso27001/06-records-of-processing-activities.md) + the [public sub-processor page](../../app/(main)/subprocessors/page.tsx) (same-change rule); confirm the Google Cloud DPA is accepted for the `make-it-compound` project. |
| **G-4** | **RentCast** shares a PII field (street address) but has **no confirmed SOC 2/ISO posture** and only a ToS-level agreement. | Confidential-PII (opt-in) | Request RentCast's security documentation / DPA; if none exists, record the residual-risk acceptance in [03-risk-assessment-and-treatment.md](../iso27001/03-risk-assessment-and-treatment.md) given the address is field-encrypted and opt-in. |
| **G-5** | **FMP + Yahoo Finance** are unmanaged external data dependencies (Yahoo via unofficial endpoints, no agreement). No customer data is shared, so risk is availability-only, but they're undocumented as dependencies. | Public (no PII shared) | Record both in the [asset inventory](../iso27001/04-asset-inventory.md) as third-party data dependencies; note the graceful-degradation fallback already exists (Yahoo→FMP→"unavailable"). No DPA needed (no personal data). |
| **G-6** | **Calendly** collects visitor PII client-side and sets a cookie (disclosed in Cookie Policy) but is **absent from the RoPA §4 / public sub-processor list**. | Confidential-PII | Add Calendly to the RoPA + public sub-processor page (or document why a client-side embed with the vendor as independent controller is excluded); confirm a DPA where EU visitors are collected. |
| **G-7** | The SOC 2 prep brief lists **Anthropic** as a live production AI processor; the code shows it is **not used at all** (Workers AI only). Presenting an Anthropic row as fact would be an unverified claim. | N/A (not a processor) | Correct the prep assumption; do not register Anthropic. Re-open only if a keyed external AI provider is actually adopted (then: Confidential-Financial processor + DPA required). |
| **G-8** | **No annual vendor review has been logged yet** (inherited from ISMS-07 §4 / risk R-14). | Process | Run the first vendor review cycle within 90 days and log it in [ISMS-07 §4](../iso27001/07-supplier-security-register.md); this register's per-vendor "Last reviewed" dates feed it. |
| **G-9** | The **field-level encryption scope-decision table** referenced by the SOC 2 prep brief **does not exist** as a standalone document; this register cross-references the Data Classification Scheme + specs/security.md as substitutes. | Documentation | Build the scope-decision table (which fields are field-encrypted and why) as a SOC 2 artifact, then re-point this register's "Sensitivity tier" column at it. |
| **G-10** | Several vendors' **SOC 2 Type II reports are asserted from a published trust page but not yet obtained** (Supabase ISO, Resend, Sanity, Paddle current report). | Process | During the annual review, download and file the current SOC 2 Type II report (or bridge letter) for each Critical/High vendor as auditor evidence. |

---

## 5. Cross-reference check against existing policy documents

Per the SOC 2 brief, this register was checked against the Information Security
Policy, Data Retention Policy, and Access Control Policy. **Discrepancies are
flagged here, not silently resolved** — each is a real gap between documented
policy and actual practice:

- **vs. [ISMS-07 Supplier Register](../iso27001/07-supplier-security-register.md) and
  [RoPA §4](../iso27001/06-records-of-processing-activities.md):** both list 8
  vendors (Cloudflare, Supabase, Plaid, Paddle, Resend, Sentry, RentCast, Sanity).
  This register found **three additional live data-touching vendors they omit —
  Google/Firebase FCM, FMP/Yahoo, and Calendly** (G-3, G-5, G-6). This is a real
  documented-vs-actual gap: the "authoritative" sub-processor lists are
  incomplete. **Flagged, not silently added** — the fix belongs in the same
  change that updates those documents.
- **vs. [Data Classification Scheme](../iso27001/05-data-classification.md):** no
  contradiction. The tiers used here are that document's levels. The one gap is
  the missing scope-decision table the brief expected (G-9), which is a
  documentation gap, not a conflict.
- **vs. [Access Control Policy](../iso27001/08-access-control-policy.md):** no
  contradiction. Vendor access is via scoped API keys held as Worker secrets
  (least-privilege, per that policy). The out-of-band Worker-secret caveat
  (G-1/G-2) is where "revoke on offboarding" (that policy's principle) needs a
  manual `wrangler secret list` check the register can't perform from the repo.
- **Data Retention:** the retention/offboarding column here is consistent with
  [RoPA §2](../iso27001/06-records-of-processing-activities.md) and
  [docs/data-retention.md](../../docs/data-retention.md) — Plaid data 24-mo
  hot/archived, audit log retained, Paddle invoices retained per tax law. No
  conflict found.

---

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — SOC 2 vendor risk register. Confirmed vendor list via codebase grep; added Google/FCM, FMP/Yahoo, Calendly (absent from ISMS-07/RoPA); flagged Anthropic as NOT a live processor; recorded Stripe/ConvertKit/Teachable as removed. |
