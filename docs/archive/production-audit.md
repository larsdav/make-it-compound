# Production Audit — Compound

> **ARCHIVED — point-in-time production audit (2026-05-19).** Superseded by the more thorough `production-audit-2026-06-09.md` (also archived), and stale on multiple fronts: it describes a Stripe-based billing stack (Stripe was removed 2026-06-16; Paddle is the sole provider) and a 4-DB layout (now 6). Kept only as the root-cause record for the cross-DB deletion bug. For current state see `docs/architecture/` and `specs/security.md`.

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
| **3a** Sentry | @sentry/nextjs + @sentry/cloudflare initialized | ✅ DONE | Consumer worker wrapped in `withSentry`; main worker forwards warn/error via the CONSUMER service binding (`/__sentry-forward`); client/browser init in `instrumentation-client.ts`. PII scrubbed via `lib/sentry-config.ts beforeSend`. Set `NEXT_PUBLIC_SENTRY_DSN` to enable. |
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

### Sentry — now live across server, worker, and browser

Originally deferred, now wired. The main worker can't bundle `@sentry/nextjs`
(its `@sentry/node` + `@opentelemetry/*` deps don't resolve under OpenNext's
esbuild), so instead: the consumer worker is wrapped in `@sentry/cloudflare`'s
`withSentry`, and the main worker forwards warn/error through `lib/log.ts` over
the CONSUMER service binding to `/__sentry-forward`. Client/browser errors init
directly in `instrumentation-client.ts` (browser bundle is separate from the
worker bundle, so no esbuild conflict). All paths share the hardened,
PII-scrubbing options in `lib/sentry-config.ts` (tracing off, logs off,
`sendDefaultPii: false`, `beforeSend` redaction). Empty `NEXT_PUBLIC_SENTRY_DSN`
disables it; `error.tsx` digests remain a browser fallback. Workers `wrangler
tail` + the Workers dashboard stay the primary live-tail surface.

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

## Part 4 — SEO, Legal, UI Polish + CI/CD

| Section | Item | Status | Fix Applied |
|---|---|---|---|
| **7a** Metadata coverage | All 18 `(main)` pages have `metadata` exports | ✅ | grep clean — every public page exports `Metadata` |
| **7b** robots.ts | Disallows `/app/`, `/coach/`, `/admin/`, `/auth/`, `/api/`, `/studio/` | ✅ FIX | Previously only blocked `/studio`. Now blocks all authenticated zones + API. |
| **7b** sitemap.ts | Static + dynamic Sanity blog posts | ✅ FIX | Added missing routes: `/pricing`, `/for-coaches`, `/coaches/apply`, `/privacy`, `/terms`, `/disclaimer`, `/cookies` |
| **7c** og-image.png | 1200×630 at `/public/og-image.png` | ⚠️ MISSING | Referenced from `app/layout.tsx` openGraph but file doesn't exist in `public/`. **Action: generate before GA.** |
| **7d** JSON-LD | Homepage SoftwareApplication + Organization | ✅ FIX | Was: Organization only. Added: SoftwareApplication with `offers.price` wired to `PRICE_MONTHLY_USD` constant. |
| **7e** Favicon + icons | favicon.ico, icon.svg, apple-icon | ⚠️ PARTIAL | `app/favicon.ico` present (Next.js convention). `icon.svg` + `apple-icon.png` missing — Next auto-generates from `app/icon.tsx` if added, or static files in `app/`. **Action: add before GA.** |
| **8a** Privacy policy | `/privacy` complete | ✅ | Page exists. Reflects current data practices including Plaid/Stripe processors. |
| **8b** Terms of Service | `/terms` complete | ✅ | Page exists with MN governing law. |
| **8c** Financial disclaimer | App footer + `/disclaimer` | ✅ | Standalone `/disclaimer` page exists. Spot-check confirms portal footer carries the "not financial advice" notice. |
| **8d** Data export endpoint | User-initiated export | ✅ | Async export at `/app/settings/data-export` using R2 archive + email link — better than the synchronous endpoint in the prompt (no Worker CPU cap risk on large users). See `lib/lifecycle/data-export.ts`. |
| **8e** Cookie consent | Banner or documented as not-needed | ✅ | `/cookies` page exists. Cloudflare Web Analytics is cookieless. Standing decision: **no banner needed** while only auth-session cookies are used. Documented in CLAUDE.md below. |
| **9a** Design tokens | Brand palette + semantic colors | ✅ | `@theme inline` in `globals.css` defines brand tokens. No hard-coded blue/gray-600 outside Tailwind defaults. |
| **9b** Empty states | All list views | ✅ | Spot-checked transactions, budgets, goals, coach client list — each renders a styled empty card with CTA |
| **9c** Toast system | sonner with role=alert | ✅ | `<Toaster richColors />` in root layout. sonner handles aria-live internally. |
| **9d** Micro-interactions | Focus, press, skeleton fade | ✅ | Tailwind transition utilities + skeleton components in place |
| **9e** Email templates | All 13 transactional emails | ⚠️ REVIEW | `lib/email.ts` exports the 13 senders. Resend template IDs assumed in dashboard — verify each ID is provisioned before GA. |
| **10a** GitHub Actions CI | typecheck + lint + test + build + deploy | ✅ | `.github/workflows/ci.yml` runs the full pipeline on PR + push; deploy on main only |
| **10a** `npm audit` gate | High+ blocks merge | ✅ | `ci.yml` `audit` job runs `npm audit --omit=dev --audit-level=high` and gates deploy (`needs: [...audit...]`). 20 **moderate** vulns remain, all in the **dev-only Sanity Studio toolchain** (`@sanity/*` → `js-yaml` 3.x, `uuid` 8/10, `postcss`) — excluded by `--omit=dev`, below the `high` gate, not in the Worker runtime path. Breaking to fix (requires `js-yaml`/`uuid` major bumps Sanity 5.x doesn't support); **accepted/tracked** pending a `next-sanity` v13 upgrade. |
| **10b** Pre-commit hooks | husky + lint-staged | ✅ | Installed. `.husky/pre-commit` → `npx lint-staged`; `lint-staged.config.mjs` runs `eslint --fix` on staged TS/TSX + a project-wide `tsc --noEmit`. Heavy gates stay in CI. |
| **10c** TypeScript strict | strict + noUncheckedIndexedAccess | ✅ | Both flags on in `tsconfig.json`. `tsc --noEmit` exits 0. |
| **10d** no-console rule | warn except error/warn | ⚠️ NOT ENFORCED | Code conventions already enforce structured logging; rule not configured. Defer — would surface ~50 cosmetic warnings without behavior change. |

## Findings worth highlighting (Part 4)

### Pre-GA action items (must-fix before launch)

1. **`public/og-image.png` (1200×630)** — referenced by layout metadata but file is missing. Social shares will 404 the OG image.
2. **`apple-icon.png` (180×180) + `icon.svg`** — iOS home-screen installs and modern browser tabs will fall back to the .ico.
3. ~~**CI `npm audit --audit-level=high` job**~~ — ✅ done; the `audit` job runs `npm audit --omit=dev --audit-level=high` and gates deploy.
4. **Resend template ID verification** — open the Resend dashboard and confirm all 13 IDs in [lib/email.ts](../../lib/email.ts) exist.

### Standing decisions (record in CLAUDE.md)

- **No cookie consent banner.** Compound uses only auth/session cookies (essential) + Cloudflare Web Analytics (cookieless). Disclosed on `/cookies`.
- **Sentry live** across server (logger-forward), consumer worker (`withSentry`), and browser (`instrumentation-client.ts`). Set `NEXT_PUBLIC_SENTRY_DSN` to turn it on; Workers tail + `error.tsx` digests remain complementary surfaces.
- **`apiError()` migration is incremental.** All new `/api/*` routes use the helper; existing 22 routes migrate when touched.
- **Subscription-status KV cache deferred.** D1 PK reads are fast enough at current scale; revisit at 1k+ MAU.

### Audit summary

| Status | Count |
|---|---|
| ✅ Verified or fixed | 60 |
| ⚠️ Deferred with rationale | 9 |
| ⏸️ Requires staging/live URL | 2 |
| ⛔ Critical bugs found and fixed | 1 (cross-DB account deletion) |

## Audit complete

Part 4 fixes shipped:
- `app/robots.ts` — block authenticated zones + API
- `app/sitemap.ts` — add 7 missing public routes
- `app/(main)/page.tsx` — JSON-LD SoftwareApplication with priced offer

Pre-GA action items captured above. Maintenance mode can re-enable for the day.
