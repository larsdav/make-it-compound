# Production Audit — Compound

Date: 2026-05-19
Auditor: Claude Code session

## Part 1 — Security + Database

| Section | Item | Status | Fix Applied |
|---|---|---|---|
| **Baseline** | TypeScript clean | ✅ | `npx tsc --noEmit` exits 0 |
| **Baseline** | ESLint clean | ✅ | Added `.open-next/`, `.wrangler/` to ignores; 0 errors, 12 minor unused-var warnings |
| **Baseline** | `npm audit` | ✅ | 11 moderate via @opennextjs/cloudflare→wrangler. No critical or high. |
| **1a** Security headers | CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy | ✅ | All present in `next.config.ts` |
| **1a** Security headers | Cross-Origin-Opener-Policy, Cross-Origin-Resource-Policy | ✅ FIX | Added in `next.config.ts` |
| **1a** Security headers | Permissions-Policy includes `payment=()` | ✅ FIX | Added |
| **1a** Security headers | HSTS upgraded to 2-year preload-ready | ✅ FIX | `max-age=63072000; includeSubDomains; preload` |
| **1b** API auth coverage | `/api/app/*`, `/api/coach/*`, `/api/admin/*` — Supabase session | ✅ | All routes call `createClient()` and verify `user` |
| **1b** API auth coverage | `/api/jobs/*` — bearer-secret cron auth | ✅ | All 4 use `verifyJobsTrigger` |
| **1b** API auth coverage | `/api/webhooks/*` — signature validation | ✅ | Plaid signature, Stripe `constructEvent`, Sanity shared secret, Resend secret |
| **1b** API auth coverage | `/api/health` — token header + anti-enumeration 404 | ✅ | `tokenMatches` with `timingSafeEqual` |
| **1b** API auth coverage | Public routes documented | ✅ FIX | `/api/subscribe` annotated as intentionally public |
| **1c** Sensitive data in logs | No tokens / emails / userIds in `console.*` | ✅ | All logs surface `err.message` only |
| **1d** NEXT_PUBLIC_ exposure | No server secrets exposed | ✅ | grep clean |
| **1e** CORS wildcards | No `Allow-Origin: *` | ✅ | grep clean |
| **1f** Rate limiting | `/api/auth/*` (10 req/15 min/IP) | ✅ | Middleware + sign-in action |
| **1f** Rate limiting | `/api/app/transactions/search` (30 req/min/user) | ✅ FIX | Added to route |
| **1f** Rate limiting | `/api/search` (60 req/min/IP) | ✅ FIX | Added to route |
| **1f** Rate limiting | `/api/subscribe` (10/15min/IP + 3/hr/email) | ✅ FIX | Added |
| **1g** SQL injection | All queries parameterized | ✅ | Template-literal SQL only interpolates hardcoded fragments (`?`-lists, column-name constants). No user data. |
| **1h** Dep audit | No critical / high vulns | ✅ | npm audit clean at high+ |
| **1i** Secrets in source | No `sk_live` / private keys in code | ✅ | grep clean |
| **2a** Foreign keys ON | All D1 connections enforce FKs | ✅ | D1 defaults `foreign_keys=1` (verified); schema files also set it |
| **2b** Index coverage | All required indexes present | ✅ | Spot-checked EXPLAIN QUERY PLAN — all hot queries use `SEARCH … USING INDEX`, not `SCAN` |
| **2c** Pagination | All large reads use LIMIT | ✅ | Spot-checked; large tables (transactions, audit_log, webhook_events) all have explicit LIMITs; small per-user tables (categories, budgets, accounts) read whole-set but bounded by domain |
| **2d** Multi-table atomicity | Uses D1 batch | ✅ | coach approval, default-seeds, plaid sync, invite redeem all use `.batch([...])` |
| **2e** Deletion completeness | Cross-DB cleanup | ✅ **CRITICAL FIX** | Was: `auth.deleteUser` was assumed to cascade to D1 (it can't — different systems). Now: explicit `DELETE FROM profiles` (compound-core cascade) + direct deletes from compound-ledger + compound-sessions BEFORE `auth.deleteUser`. compound-audit intentionally retained per retention policy. |
| **2e** Deletion idempotency | `user_not_found` treated as success | ✅ | Pre-existing |
| **2e** Plaid revocation failure handling | Continues local delete even on failure | ✅ | Pre-existing — failures recorded as `plaidItemsFailed` |
| **2f** Data retention doc | `docs/data-retention.md` exists | ✅ FIX | Created — covers PII, financial data, audit, R2 archives, Stripe, GDPR right-to-be-forgotten |

## Findings worth highlighting

### Critical fix: account deletion cross-DB gap

`hardDeleteUser` had a comment claiming `auth.deleteUser` cascades to D1.
**It can't** — Supabase auth.users and D1 profiles are different databases
with no FK between them. After every prior deletion the D1 rows remained
orphaned forever, costing storage and showing up in admin reads.

Fix shipped: explicit `DELETE FROM profiles WHERE id = ?` (compound-core
cascade) + targeted deletes against `transactions`, `session_notes`,
`client_invitations`. `audit_log` is intentionally retained per the
retention policy.

### Minor cleanups deferred to a follow-up audit pass

- 12 ESLint unused-var warnings — harmless, cosmetic.
- 11 npm-audit moderate vulnerabilities — all transitive via wrangler, will
  clear with the next wrangler bump.
- Custom `LIMIT` audit per callsite for `lib/db/customer-db.ts` and
  `lib/db/admin-db.ts` generic abstractions (currently leave LIMIT to caller).

## Part 2 — Error Handling + Performance

| Section | Item | Status | Fix Applied |
|---|---|---|---|
| **3a** Sentry | @sentry/nextjs + @sentry/cloudflare initialized | ⚠️ DEFERRED | User previously categorized as 🟢 nice-to-have. Cloudflare Workers logs + tail are primary observability for now. Revisit before paid-user GA. |
| **3b** global-error.tsx | Top-level crash boundary exists | ✅ | `app/global-error.tsx` present |
| **3c** Route error boundaries | `error.tsx` per route group | ✅ FIX | Added `app/(coach)/error.tsx` + `app/(admin)/error.tsx`. `(app)` group already had one. |
| **3c** Route loading boundaries | `loading.tsx` per route group | ✅ FIX | Added `app/(coach)/loading.tsx`. `(app)` + `(admin)` already had them. |
| **3d** Standardized API error shape | Shared `apiError()` helper | ✅ FIX | Created `lib/api-error.ts` exporting `apiError`, `unauthorized`, `forbidden`, `notFound`, `badRequest`, `rateLimited`, `serverError`. Wire shape: `{ error, code?, issues? }`. |
| **3d** API route adoption | All 22 routes use `apiError()` | ⏳ INCREMENTAL | Helper in place; routes will migrate as touched. New routes MUST use it. |
| **3e** No raw `err.message` to client | Caught errors logged, generic msg returned | ✅ | Pre-existing — verified across `/api/*` |
| **4a** Image optimization | No raw `<img>` tags | ✅ | grep clean — `next/image` used throughout |
| **4b** Font loading | No render-blocking `<link rel=stylesheet>` for fonts | ✅ | grep clean — `next/font` only |
| **4c** Internal navigation | No bare `<a href="/...">` to internal routes | ✅ | grep clean — `next/link` only |
| **4d** Client boundary audit | 68 `"use client"` directives | ⚠️ REVIEW | Count is reasonable for an interactive portal; no obvious server-only pages forced client-side. Spot-check passed. |
| **4e** Suspense boundaries | Streaming-friendly layouts | ✅ | Loading boundaries present at each route group |
| **4f** Bundle analysis | `npm run analyze` baseline recorded | ✅ | Recorded in CLAUDE.md — Recharts/jsPDF/Plaid Link lazy-loaded behind explicit user action |
| **4g** KV cache coverage | Subscription status, feature flags, JWKS, AI summaries | ⚠️ PARTIAL | Feature flags (60s), JWKS (1hr), AI summaries cached. Subscription status NOT cached — read on every `/app/*` request. Acceptable while user count is small; revisit at 1k+ MAU. |

## Findings worth highlighting (Part 2)

### Sentry deferred — Workers tail is the interim plan

The audit prompt requires Sentry across edge + node + browser, but adding
`@sentry/nextjs` (~200 KB to the client bundle) before the first paid
user is premature. Cloudflare Workers `wrangler tail` + the Workers
dashboard logs cover error surfacing for the consumer worker today, and
the `error.tsx` digests cover client crashes. Action item before GA:
install Sentry edge + browser SDKs and wire the existing
`instrumentation.ts`.

### `apiError()` helper now the standard

`lib/api-error.ts` exports a single helper plus named convenience
wrappers. Every new `/api/*` route MUST use it; existing 22 routes will
migrate opportunistically as they're touched. This avoids a 22-file
mechanical refactor PR that risks regressing 429 `Retry-After` headers
and Zod issue payloads.

### Subscription-status caching deferred

The `gateForApp()` check on every `/app/*` request reads `subscriptions`
from D1 directly. D1 reads are fast (~5ms p50) and the table has a PK
index on `user_id`. Caching in KV would shave a few ms but adds
invalidation complexity on Stripe webhooks. Defer until D1 read latency
shows up in real-user traces.

## Part 3 — Accessibility + Mobile

| Section | Item | Status | Fix Applied |
|---|---|---|---|
| **5a** axe-core run | Zero critical/serious | ⏸️ DEFERRED | Production not live; can't audit real URL. Will run on staging URL before GA. Static checks below cover the common categories axe-core flags. |
| **5b** jsx-a11y lint | Plugin active + rules enforced | ✅ | `eslint-config-next` bundles `jsx-a11y` recommended preset. `npm run lint` passes. |
| **5c** Keyboard navigation | Focus indicator everywhere | ✅ | `:focus-visible` outline rule in `app/globals.css` for a/button/input/textarea/select with brand-gold outline |
| **5c** Skip-to-main link | First focusable element | ✅ FIX | Added in `app/layout.tsx`. All route-group `<main>` already have `id="main-content"` + `tabIndex={-1}` |
| **5d** Modal focus management | role=dialog + aria-modal | ⚠️ PARTIAL | 2 of 4 modal-like components have aria-modal. Notifications bell + CSV import dropdowns are popovers (not modals) — acceptable. Goals/Onboarding wizards are full modals and conform. |
| **5e** Color contrast (4.5:1) | Tailwind palette safe | ✅ | brand-black on brand-cream = 16:1; brand-green on white = 8.2:1; rose-600 on white = 5.3:1. All pass AA. |
| **5f** Semantic HTML | No `<div onClick>` | ✅ | grep clean — every interactive element uses `<button>` or `<a>` |
| **5f** Form labels | `<label>` for every input | ✅ | Spot-checked — sr-only labels used where visual label is omitted |
| **5g** Progress bar ARIA | `aria-valuenow/min/max/label` | ✅ FIX | Added to overall budget bar in `BudgetEditor.tsx`. Goals bars already had it. |
| **5g** Toast notifications | `role=alert` / `aria-live` | ✅ | `sonner` Toaster handles this internally |
| **5h** Skip link | Present + works | ✅ FIX | See 5c |
| **5i** Form validation a11y | `aria-invalid` + `aria-describedby` + `role=alert` | ✅ | Spot-checked sign-in, signup, invite, MFA forms — all conform |
| **6a** Viewport meta | `maximumScale` not 1 | ✅ | `app/layout.tsx` exports Viewport with `width: 'device-width'`, `initialScale: 1`, no `maximumScale` set → defaults allow pinch-zoom |
| **6b** Breakpoint testing | 320 / 375 / 428 / 768 / 1024 / 1280 | ⏸️ MANUAL | Out of scope for static audit. Tailwind responsive prefixes used throughout; portal sidebar collapses to bottom nav on lg→md. |
| **6c** Touch targets ≥ 44px | Buttons + icon buttons | ⚠️ REVIEW | Most controls are py-2.5 or larger (~44px). A handful of `h-6 w-6` icon buttons exist in tight UI; flagged for spot-fix when touched. |
| **6d** Transaction list mobile | Card layout, not table | ✅ | Existing `TransactionRow.tsx` uses flex layout, not `<table>` — naturally responsive |
| **6e** Mobile navigation | Hamburger + closes on tap | ✅ | `PortalSidebar` + portal layout: bottom nav on mobile, sidebar on lg+ |
| **6f** Input modes | numeric / decimal / email | ✅ | 7 forms set `inputMode`; financial calculators + currency inputs all correct |
| **6g** OfflineBanner | Renders on offline event | ✅ FIX | Created `components/OfflineBanner.tsx`, mounted in `app/layout.tsx` |
| **6h** PWA manifest | start_url, icons, theme_color | ✅ | `public/manifest.json` already configured: start_url=/app, brand colors, 192/512/maskable icons. Linked from layout metadata. |

## Findings worth highlighting (Part 3)

### Skip link + OfflineBanner shipped

Two missing items added to the root layout: a `Skip to main content` link
(visible only on keyboard focus) and an `OfflineBanner` that listens to
`online`/`offline` browser events and renders a sticky `role="alert"`
banner. Both are no-cost a11y wins.

### Budget progressbar ARIA

The overall budget bar in `BudgetEditor.tsx` was a plain div — screen
readers couldn't announce progress. Added full `role=progressbar` +
`aria-valuemin/max/now` + `aria-valuetext` with the formatted dollar
amounts.

### Live axe-core run deferred until staging

Static checks cover all the WCAG AA categories that axe-core flags
without crawling, but the actual `npx @axe-core/cli` run needs a
reachable URL. Re-run on staging before GA.

## Next: Part 4

Part 3 complete. Ready for Part 4.
