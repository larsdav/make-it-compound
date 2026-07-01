# Asset Inventory

**Document:** ISMS-04 | **ISO 27001:2022:** Annex A.5.9
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and whenever a store/service/binding is added.

> The machine-readable companion to this inventory is
> [lib/lifecycle/user-data-registry.ts](../../lib/lifecycle/user-data-registry.ts),
> which enumerates every user-data store and drives both the deletion flow and
> the GDPR export — so the inventory can't silently drift from the code.

---

## 1. Information assets (data)

| Asset | Store | Classification | Owner |
|---|---|---|---|
| Account PII (email, name, household, income) | `profiles` (compound-core, D1) | Confidential-PII | Founder |
| Transactions & categorization | `transactions` (compound-ledger, D1) + Vectorize embeddings | Confidential-Financial | Founder |
| Account balances / connected accounts | compound-core (D1) | Confidential-Financial | Founder |
| Plaid access tokens, item IDs, account masks | compound-core (D1), **encrypted** | Secret | Founder |
| Budgets, goals, debts, categories, budget methods | compound-core (D1) | Confidential-Financial | Founder |
| Coach session notes | `session_notes` (compound-sessions, D1), **encrypted** | Confidential-Sensitive | Founder |
| Home-value / property address | compound-core (D1), **encrypted** | Confidential-PII | Founder |
| Audit log | `audit_log` (compound-audit, D1) + R2 cold archive | Confidential (retained, tamper-evident) | Founder |
| Sessions / auth identity | Supabase Auth + compound-sessions (D1) | Confidential | Founder |
| Notifications | compound-notifs (D1) | Internal | Founder |
| Billing/subscription refs | compound-core (D1); card data at Paddle only | Confidential | Founder |
| Data exports (user-requested) | R2 (`compound-files`), short-lived | Confidential-Financial | Founder |
| Marketing contacts / newsletter | Resend | Confidential-PII | Founder |

## 2. Software / service assets

| Asset | Description |
|---|---|
| Main worker | Next.js app on Cloudflare Workers (OpenNext) — web + `/api/*`. |
| Consumer worker | Background jobs, queue consumers, Plaid sync, email queue, winback. |
| Cloudflare Workflows | `PlaidOnboardingWorkflow`, `AccountDeletionWorkflow`. |
| NotificationHub | Durable Object for realtime/notification fanout. |
| Mobile app | Expo/React Native (`mobile/`), consumes `/api/*`. |
| CI/CD | GitHub Actions (`.github/workflows/ci.yml`) — gates + deploy. |

## 3. Infrastructure / platform assets

| Asset | Provider |
|---|---|
| Six D1 databases (core, ledger, audit, sessions, cache, notifs) | Cloudflare |
| R2 buckets (files/exports/avatars; object-locked audit bucket) | Cloudflare |
| KV namespaces (caches, rate-limit, kill-switches) | Cloudflare |
| Queues (+ DLQ), Vectorize, Workers AI, Browser Rendering | Cloudflare |
| Auth / identity | Supabase |
| Secrets store | Cloudflare Worker secrets + GitHub Actions secrets |

## 4. Sub-processor assets

See [07-supplier-security-register.md](07-supplier-security-register.md):
Cloudflare, Supabase, Plaid, Paddle, Resend, Sanity, Sentry, RentCast.

## 5. Key personnel / roles

Single operator (Founder) holds all ISMS roles — see
[00 §6](00-information-security-policy.md). This is itself tracked as risk R-12.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
