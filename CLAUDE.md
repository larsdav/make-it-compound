# Make It Compound — Project Context

This file is the **operational playbook**: how to deploy, the contracts to enforce
in review, known issues, secrets, and pre-launch checklists. The **behavioral
source of truth** (what each domain must do) lives in **[specs/](specs/)** — read
those before changing a domain.

## Specifications (read before changing behavior)

[specs/](specs/) holds one behavioral-contract file per domain — invariants
(MUST/MUST NOT), data model, flows, edge cases, implementing files. Their purpose:
behavior is spelled out, not rediscovered, so features can't be silently
reverted/deleted/regressed.

- **Before changing a domain, read its spec.** [specs/README.md](specs/README.md)
  is the index + governance rules.
- **Specs and code ship together** — a change that alters documented behavior is
  incomplete until the matching spec is updated in the same change.
- **Precedence on conflict:** running code (verify it) → `specs/` → this CLAUDE.md
  → `docs/` → comments. CLAUDE.md is the operational layer; specs are the
  behavioral contracts. They were verified against the code on 2026-06-04.

### Where each topic lives

| Topic | Spec |
|---|---|
| Product model, zones, tech stack, repo layout, workers | [specs/00-architecture.md](specs/00-architecture.md) |
| Magic-link auth, sessions, MFA, Turnstile, profile cache | [specs/auth-and-sessions.md](specs/auth-and-sessions.md) |
| Consumer + coach Paddle billing, gating, household bundle | [specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md) |
| Plaid: Link, webhook sync, balance cache, item health, cost | [specs/plaid-integration.md](specs/plaid-integration.md) |
| Coach apply/approve, invites, session notes, limits, gating | [specs/coach-platform.md](specs/coach-platform.md) |
| Transactions, splits, category `kind`/`flow_role`, rules | [specs/transactions-and-categorization.md](specs/transactions-and-categorization.md) |
| Budgets, expected income, cover, goals, debts, net worth | [specs/budgets-goals-debts.md](specs/budgets-goals-debts.md) |
| Home-value (AVM) property valuation, provider abstraction, refresh cron | [specs/home-value-integration.md](specs/home-value-integration.md) |
| Budget methods (Plan Ahead, zero-based, 50/30/20), setup flows, coach method cards, method-aware AI summaries | [specs/budget-methods.md](specs/budget-methods.md) |
| AI surfaces, models, caching, fallbacks, Vectorize isolation | [specs/ai-features.md](specs/ai-features.md) |
| In-app + email + push, NotificationHub DO, realtime invalidation | [specs/notifications-and-realtime.md](specs/notifications-and-realtime.md) |
| Account deletion, archival, retention, R2 cold storage | [specs/data-lifecycle-and-retention.md](specs/data-lifecycle-and-retention.md) |
| Identity rule, encryption, audit, anomaly, rate limits, headers | [specs/security.md](specs/security.md) |
| Six D1 DBs, migration discipline, query rules, sharding | [specs/database-and-migrations.md](specs/database-and-migrations.md) |
| Consumer worker, crons, queues, workflows, fanout | [specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md) |
| REST mirror surface, bearer auth, native push, shared schemas | [specs/mobile-and-api.md](specs/mobile-and-api.md) |
| Home/pricing/blog/resources, Sanity, legal acceptance, naming | [specs/marketing-content-legal.md](specs/marketing-content-legal.md) |

Operational/architectural references also live under `docs/` (ai-usage, api,
background-jobs, cold-start-and-worker-split, competitive-matrix, data-retention,
db-split-plan, health-check, infrastructure, ledger-sharding-runbook,
production-audit, runbook (disaster recovery — root `RUNBOOK.md` is routine ops),
scale-roadmap, test-coverage-analysis, workflows), plus `README.md`, `RUNBOOK.md`,
`SECURITY.md`. **New devs start with [docs/app-overview.md](docs/app-overview.md)**
— the whole-app front door (zones, every UI surface, flows) that links into the
specs.

---

## Brand (2026-06-11 rebrand — brand sheet is law)

All colors come from **`lib/brand.ts`** (web) or **`packages/shared/brand.ts`**
(mobile — identical mirror; mobile can't reach `lib/`). **Never hardcode a hex
value in a component.** The visual spec is `/public/brand/brand-sheet.html`
(source assets in `/logo`). Palette: Evergreen `#0E5A41` (primary), Pine
`#1C8A64`, Gold `#D9952B` (gradient to Gold-Light `#F2BD55`), Mint `#5FC79B`,
Ink `#11281F` (text), Sage `#5B7567` (muted text), Paper `#FBFAF4` (light bg),
Off-white `#F4FAF6`.

- **Token definition sites (keep in sync, they can't import each other):**
  `packages/shared/brand.ts` (canonical source of truth) → `lib/brand.ts`
  (exact mirror) → the `@theme` block in `app/globals.css` (Tailwind v4) →
  `mobile/tailwind.config.js` (NativeWind). Edit shared first, then mirror
  down. A jest guard (`packages/shared/__tests__/brand-sync.test.ts`, runs in
  the root suite) fails if the two TS files ever diverge.
- **Dark mode (one palette — INK — on both platforms; divergence resolved
  2026-06-11):**
  - **Both web portal and mobile use near-neutral INK surfaces** — the
    `ink950…300` scale (page `ink900 #0E1512`, cards `ink800 #151F1B`,
    elevated/hover `ink750 #1A2520`, inputs/skeletons `ink700 #1F2C27`,
    borders = low-alpha white `white/8`–`white/5`, text `ink50 #F0F2F1` warm
    near-white). Dark mode is NOT all-green: pine/mint and gold are ACCENTS
    that pop on the ink surfaces (mint = interactive/active/success, gold =
    warning/premium). Primary button fill is `pine-deep #1A8560` (flat pine
    fails 4.5:1 under white labels) — on web, solid `bg-brand-green
    text-white` fills carry `dark:bg-pine-deep`. The deep-evergreen
    `dark-900…100` scale remains for decorative brand surfaces only
    (gradients, heroes, featured cards, the always-dark marketing footer) —
    never as a `dark:` UI surface.
  - Dark mode exists on the **portal** (`/app`, `/coach`, `/admin`) and the
    **mobile app** only; the **marketing site is light-only** by design.
- The Tailwind neutral families (`gray/slate/zinc/neutral/stone-*`) are
  remapped in `app/globals.css` to a warm green-tinted ramp — using them is
  fine, they can no longer render a cold gray.
- Gold as TEXT on light surfaces uses `gold-deep #9C6210` (flat gold fails
  AA); gold text on dark/green surfaces uses `gold-light #F2BD55`. On dark
  surfaces primary interactive is Pine/Mint (evergreen fails contrast).
- Canonical gradients (CSS utilities in globals.css): `bg-gradient-gold`
  (0deg D9952B→F2BD55), `bg-gradient-deep-evergreen` (135deg 0F624A→0A3B2B,
  heroes/featured cards), `bg-gradient-evergreen-to-deep` (160deg, CTA bands).
- The marketing **footer is always dark** (`dark-800`, reversed logo). Logo
  variants: `logo-horizontal.svg` on light, `logo-horizontal-reversed.svg` on
  dark — never tint/filter a logo.

## Mobile app (rebuilt 2026-06-09/10 — Sessions 1–5 COMPLETE, full web parity)

The previous client at `apps/mobile/` was **deleted and replaced** by a
greenfield rebuild at **`mobile/`** (Expo SDK 54) plus **`packages/shared`**
(types/schemas/utils shared web↔mobile). The old app is recoverable from git
history before the 2026-06-09 working tree if ever needed. Build state, API
inventory, and binding architecture decisions:
[mobile/docs/session-handoff.md](mobile/docs/session-handoff.md) — read it
before any mobile work. Five build sessions are done: Session 1 =
foundation/auth, Session 2 = consumer screens + push, Session 3 = coach zone
+ vitest suite + App Store docs, Sessions 4–5 (2026-06-10 evening) = **full
web parity** (goals/debts CRUD + cover sheet + rollover callouts, bills/
forecast/analytics/taxes/ask/calculator/reports/net-worth/subscriptions/
notifications screens, bearer step-up auth + MFA enrollment + recovery codes
+ session management, avatar upload, household management, coach action
items/goal proposals/cadence/session brief/PDF exports, realtime
invalidation socket).
[mobile/docs/web-parity-gaps.md](mobile/docs/web-parity-gaps.md) now lists
only deliberate web-only non-goals with rationale.

**Stack:** Expo SDK 54 · expo-router v6 (typed routes) · NativeWind v4
(Tailwind **3** config mirroring the `app/globals.css` brand tokens) ·
Reanimated v4 · TanStack Query 5 · Zustand 5 · supabase-js on
expo-secure-store. Auth = magic link via `signInWithOtp` + deep link
`compound://auth/verify` + TOTP MFA; every API call sends
`Authorization: Bearer <access token>` (resolved by `lib/auth/api-user.ts`).

**Install/build gotchas (hard-won, do not regress):**
- `mobile/` is **NOT an npm workspace** — own `node_modules` + lockfile
  (`cd mobile && npm install`), shared package linked via
  `file:../packages/shared`. Workspace hoisting resolves NativeWind against
  the web app's Tailwind v4 and breaks (NativeWind requires v3).
- `babel-preset-expo` is an explicit devDependency pinned to the SDK line
  (`~54.0.11`); newer majors drop transforms this Hermes still needs
  (symptom: `hermesc` "private properties are not supported").
- Metro config is `metro.config.cjs`; debug config errors with
  `node -e "require('./metro.config.cjs')"` — Metro's `import()` fallback
  masks the real error on Windows.
- Root `tsconfig.json` / `eslint.config.mjs` / `jest.config.ts` exclude
  `mobile/` + `packages/` — keep it that way. Shared-utils tests run in root
  jest (`npx jest packages/shared`); mobile verification is
  `cd mobile && npx tsc --noEmit && npx vitest run && npx expo export --platform ios`.

## Mobile Development (rules for any work in `mobile/`)

**Stack:** Expo SDK 54 (managed/CNG workflow) · expo-router v6 (typed routes)
· NativeWind v4 on a Tailwind-3 config · Reanimated v4 · TanStack Query 5 ·
Zustand 5 · React Hook Form + Zod · @sentry/react-native.

**Location:** `mobile/` — sibling to the Next.js `app/` and `packages/shared`.
NOT an npm workspace (own `node_modules` + lockfile; see gotchas above).

- **Shared types:** wire types live in root `schemas/api/responses.ts` and are
  re-exported through `packages/shared` — import from `@compound/shared`;
  never hand-write a response shape in `mobile/`.
- **Auth tokens:** always `expo-secure-store` (adapter in `mobile/lib/supabase.ts`)
  — never AsyncStorage for anything sensitive.
- **API calls:** always through `mobile/lib/api.ts` — never raw `fetch()` in a
  screen. New endpoints get a method there + a key in `constants/queryKeys.ts`.
- **Lists:** `FlashList` from `@shopify/flash-list` — never `FlatList`.
- **Currency:** integer cents end-to-end; inputs use `CurrencyInput`
  (`inputMode="decimal"`) — never `keyboardType="numeric"` free-text.
- **Loading states:** the screen's named skeleton from
  `mobile/components/skeletons` — never full-screen spinners (an
  `ActivityIndicator` is allowed only as a list-footer pagination affordance or
  inside a `Button`). Full convention: "Skeleton Loaders" section below.
- **Touch targets:** ≥ 44pt (`MIN_TOUCH_TARGET`) on every interactive element.
- **Errors:** user copy via `messageForError()` in `mobile/lib/errors/messages.ts`
  — never show raw `ApiError.message`/code slugs. Branch on `ApiError.code`.
- **Analytics:** `trackEvent()` in `mobile/lib/analytics.ts` (fire-and-forget,
  no PII, event must be in the server's CLIENT_EVENTS allowlist) — never call
  `/api/analytics/event` directly from a screen.
- **Sentry:** `@sentry/react-native` only; 401s are never reported (routine
  expiry — handled in `lib/api.ts`).
- **Coach zone is read-only on client data.** `(coach)` screens may mutate
  only coach-owned resources (session notes, invites, messages); there is no
  client-data write path on the coach REST mirrors — don't add one.
- **Date inputs:** always `DateField` from `components/ui` — never render
  `@react-native-community/datetimepicker` inline (on Android it mounts a
  one-shot dialog: pops on mount, can't reopen, and two stack).
- **Recurring cadence math:** monthly totals/occurrence counts come from
  `@compound/shared` `utils/bills.ts` (`billsMonthTotalCents` etc., the web
  calendar's projection) — never sum `typicalCents` once per merchant.
- **Budget target editors operate on the RAW target** (`budgetedCents −
  rolloverCents`) — prefilling the envelope compounds rollover into the
  target on save (2026-06-11 audit bug).
- **New aggregate fields mobile consumes are `.optional()`** in
  `schemas/api/responses.ts` with a UI guard, so an app build that ships
  before the server deploy degrades instead of rendering NaN.
- **Colors:** only `constants/colors.ts` tokens (incl. `onPrimary`,
  `warningSurface`, `dangerSurface`, `backdrop`, `shadow`, `ripple`); the
  category color presets in `settings/categories.tsx` are the one
  sanctioned hex list (user-pickable data mirroring the web manager).
- **Theming (2026-06-11):** mobile has dark mode. The exported `colors`
  object is theme-DYNAMIC (getter-backed; flipped by
  `contexts/ThemeContext.tsx`) — never snapshot `colors.x` into a
  module-level constant; read it inside render. The NativeWind semantic
  classes (`bg-background`, `text-foreground`, `bg-surface`, `border-border`,
  …) resolve through CSS variables injected by ThemeProvider and flip
  automatically; opacity modifiers (`bg-primary/50`) do NOT work on those
  var()-backed tokens — use a dedicated token (e.g. `warningSurface`).
  Preference (System/Light/Dark) lives in Settings → Appearance, persisted in
  secure-store under `mic-theme-mode`; "System" follows the device theme.
  Dark surfaces are the near-neutral INK scale (`ink900 #0E1512` page,
  `ink800 #151F1B` cards — see Brand section); pine/mint/gold are accents on
  them, never the surface. In dark mode `colors.muted` is `ink700 #1F2C27`
  (lighter than the card) so skeletons/progress tracks stay visible on
  cards. Status bar, Android nav-bar button style, and `keyboardAppearance`
  (Input wrapper + the OTP cells and coach note editor) all follow the
  resolved theme; the splash carries a `dark.backgroundColor #0E1512`
  variant via the expo-splash-screen plugin.

**New screen checklist:** import types from `@compound/shared` → use
`queryKeys` + `api.*` → wrap in `<Screen>` → implement loading (skeleton) /
error (`ErrorState`) / empty (`EmptyState`) / content states → pull-to-refresh
on data screens → 44pt targets → `trackEvent` at meaningful actions.

## Web ↔ Mobile parity (enforce on every change)

**The web app and the mobile app (`mobile/`) must stay in sync.** Any change
to web behavior MUST be made mobile-friendly and mirrored to the mobile app so the
two clients never diverge. Deliberate web-only non-goals live in
[mobile/docs/web-parity-gaps.md](mobile/docs/web-parity-gaps.md) — deferring a
new one means adding it there with a rationale (the list is rationale-only;
"not built yet" rows are not allowed to accumulate).

- **New/changed consumer behavior needs its REST mirror.** Web uses Server Actions;
  mobile can't call those. Every consumer-facing Server Action has a parallel
  `/api/*` route, and BOTH call the same shared helper in `lib/mutations/`. If you
  add or change a Server Action, add/update the matching REST mirror in the same
  change. See the mirror map in [specs/mobile-and-api.md](specs/mobile-and-api.md).
- **Shared response shapes are the contract.** Response shapes live in
  `schemas/api/responses.ts` (server uses `satisfies`, mobile re-exports via
  `import type`). Changing a shape means updating both sides.
- **Stable error codes are part of the contract** (e.g. budget cover
  `same_category|missing_from|missing_to|insufficient`). Never rename them —
  mobile depends on them.
- **Mirror the UI/flow, not just the endpoint.** A new screen, field, or flow on
  web should have a corresponding implementation (or a tracked follow-up) in
  `mobile/`. If you intentionally defer the mobile side, say so explicitly and
  note it in `mobile/docs/session-handoff.md` — don't let it silently drift.
- **A web change is not "done" until the mobile impact is handled** (mirrored, or
  explicitly deferred with a note). Treat this like the docs/spec rule: same change,
  not later.

---

## Skeleton Loaders

Every loading state uses a skeleton — never a spinner, never null, never blank.
(Established 2026-06-11; both platforms.)

**Rule:** the skeleton is a wireframe of the real screen. Same sections, same
order, same approximate dimensions, same number of list rows (realistic count —
5 transactions / 4 budget categories / 7 clients, not 1 or 10). When data lands
the content should "fill in", not replace a different-looking UI.

**Spinner exceptions (the only ones):** inside a button to show an action in
progress, and a list-footer pagination `ActivityIndicator` on mobile. The
mobile auth/boot gate uses `BootSkeleton` (not a spinner).

**Web:**
- Primitives: `components/ui/skeleton.tsx` (`Skeleton`, `SkeletonText`,
  `SkeletonHeading`, `SkeletonAmount`, `SkeletonAvatar`, `SkeletonCard`,
  `SkeletonProgressBar`, `SkeletonBadge`; `tone="subtle"` for secondary lines,
  `delay` for stagger).
- Shared row/card skeletons: `components/skeletons/` (transaction row, budget
  category, account, client, session note, stat card, page header).
- Screen-level skeletons: `components/skeletons/screens/` — one named component
  per route, wrapped in `SkeletonScreen` (single `role="status"` +
  `aria-label`; the shapes themselves are aria-hidden).
- Every route has a `loading.tsx` that just returns its screen skeleton.
  Settings detail pages share `SettingsDetailSkeleton`.
- Shimmer: `animate-pulse`, overridden to 1.8s / 0.4-opacity trough in
  `app/globals.css`. Colors are the brand neutrals (stone-200 → `#E7E3D6`
  light, ink-700 → `#1F2C27` dark) — never a generic gray.

**Mobile:**
- Primitives: `mobile/components/ui/Skeleton.tsx` (Reanimated opacity pulse on
  the UI thread, 1.8s cycle, theme-dynamic `colors.muted` — in dark mode that
  is `ink700 #1F2C27`, a step lighter than the card surface so shimmer stays
  visible on cards; same wrapper names as web).
- Shared row/card + screen skeletons: `mobile/components/skeletons/` (+
  `screens/`), exported via its index. `SkeletonRow` is a deprecated alias for
  `TransactionRowSkeleton`.
- Row skeleton heights match the real list rows (TransactionRow = 60pt
  minHeight etc.) so the list doesn't reflow.

**Both:** repeated rows are staggered by 80ms per item via the `delay` prop.
Skeleton vs. empty state: `isLoading` (no cached data) → screen skeleton;
loaded-but-empty → `EmptyState`; error → `ErrorState` with retry; refetch with
data on screen → keep the data (RefreshControl/inline affordance). Never show
"No X yet" while the first fetch is in flight.

**Adding a new screen:** design the loaded layout first → build its skeleton in
`skeletons/screens/` mirroring it exactly → return it from the `isLoading`
branch (mobile) and the route's `loading.tsx` (web). Never render a generic
`<Skeleton className="h-4 w-full" />` strip at the screen level.

---

## Deploy Procedure

When the user says "deploy" (to dev, prod, or both), follow this sequence exactly — no need to ask for clarification.

**Every deploy runs migrations first** (step 0 below). The migrate script
tracks applied files in a `schema_migrations` table in each D1 database —
re-running it is safe and idempotent.

### Full deploy (both envs, standard order: dev first then prod)

```powershell
# 0a. Apply any pending migrations to DEV
npm run migrate:dev

# 1. Clean + deploy dev (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy:dev

# 2. Deploy consumer to dev
npm run consumer:deploy:dev

# 0b. Apply the SAME pending migrations to PROD
npm run migrate

# 3. Clean + deploy prod (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy

# 4. Deploy consumer to prod
npm run consumer:deploy
```

### Dev only
```powershell
# 0. Apply pending migrations to DEV
npm run migrate:dev
Remove-Item -Recurse -Force .open-next
npm run deploy:dev
npm run consumer:deploy:dev
```

### Prod only
```powershell
# 0. Apply pending migrations to PROD
npm run migrate
Remove-Item -Recurse -Force .open-next
npm run deploy
npm run consumer:deploy
```

### Migration commands

| Command | What it does |
|---|---|
| `npm run migrate` | Apply pending migrations to all prod DBs |
| `npm run migrate:dev` | Apply pending migrations to all dev DBs |
| `npm run migrate:status` | Show applied vs pending for prod |
| `npm run migrate:status:dev` | Show applied vs pending for dev |
| `npm run migrate:dry-run` | Preview what would be applied to prod |

The script reads each file's `-- Apply to: compound-<db>` comment to route it
to the right database. Files missing this comment cause the script to exit
with an error — add the comment before running. Files already recorded in
`schema_migrations` are skipped. Apply order is ascending by filename.

### Rules
- **Migrations on deploy — always run `npm run migrate[:dev]` as step 0.**
  Schema must never lag the worker that expects it.
  - **Apply to BOTH envs** for a full deploy — applying to only one is the
    exact cause of the 2026-05-23 `no such column` drift. The script targets
    all six DBs for the given env in one run.
  - The script is idempotent — running it twice is safe. The `schema_migrations`
    table records each applied filename; already-applied files are skipped.
  - New migration files must have a `-- Apply to: compound-<db>` comment in
    the first 5 lines. The script errors if the comment is missing.
  - **Per-env DB names:** prod uses the plain name (`compound-core`, etc.);
    dev appends `-dev`. The `--env dev` flag (used by `migrate:dev`) handles
    this automatically.
  - If a deploy adds **no** new migration files, the migrate step is a no-op
    (all files already recorded) — safe to run anyway.
- **Always** `Remove-Item -Recurse -Force .open-next` before switching deploy targets (dev↔prod). The OpenNext build appends to `.open-next/cloudflare/next-env.mjs`; stale files from a previous target cause a "Multiple exports with the same name" esbuild error.
- **Always** deploy the consumer worker after the main worker for the same env — `lib/plaid/sync.ts` runs in the consumer.
- If `npm run deploy` (prod) fails with exit code `3221226505` (Windows 0xC0000409 worker crash during static gen), retry once with a fresh `Remove-Item -Recurse -Force .open-next` — it's transient memory pressure, not a code error.
- Warnings about `duplicate-case` in `handler.mjs` and `suspicious-nullish-coalescing` are harmless pre-existing minified-bundle noise — ignore them.
- Use PowerShell syntax (`Remove-Item`, not `rm -rf`) since the shell is PowerShell on Windows.
- Never pass `--no-commit` or similar to skip env swap — the `swap-build-env.mjs` script is required to set the correct `.env.production.local` per target.

---

## Active Contracts & Known Issues

Live, must-follow rules. The full behavioral context for each is in the linked
spec; these are the short enforce-in-review versions kept in always-on context.

**Active contracts (enforce in review):**
- **Billing-provider abstraction.** All processor interaction goes through
  `getBillingProvider()` ([lib/billing](lib/billing)) — the outbound SDK surface
  (checkout, portal, cancel, pause/resume, seat-overage) AND inbound webhook
  parsing (`provider.parseWebhook` → `CanonicalBillingEvent`). New billing code
  MUST call the provider, never reach for a processor SDK directly.
  **Paddle is the SOLE provider (Stripe was removed 2026-06-16** — `lib/stripe.ts`
  is gone, the `stripe` npm dep is gone, and `getBillingProvider()` THROWS on a
  stale `BILLING_PROVIDER=stripe` rather than silently mis-billing). The
  `BillingProvider` interface is retained so a future second processor is a
  drop-in implementation, not a codebase-wide rewrite. The Paddle provider
  ([lib/billing/providers/paddle.ts](lib/billing/providers/paddle.ts)) is built to
  documented Paddle Billing shapes but UNVERIFIED against a live account — the
  prod cutover (live secrets + Default Payment Link config + sandbox end-to-end
  verification) is a gated follow-up; see
  [docs/billing-provider-paddle-findings.md](docs/billing-provider-paddle-findings.md).
  The single-writer invariant is unchanged: the webhook (`/api/webhooks/paddle`)
  is still the only thing that writes `subscriptions`/`coach_subscriptions` (ref
  columns stay named `billing_*_ref` — opaque provider ids, deliberately not
  renamed). (Detail: [specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md).)
- **Profile-cache invalidation.** The middleware serves the per-request profile
  row from KV (`profile:<userId>`, 300s, in [lib/subscription.ts](lib/subscription.ts)).
  Any new code path that writes a cached profile column — `role`,
  `onboarding_completed_at`, `deletion_scheduled_at`, `full_name`,
  `preferred_timezone`, `avatar_r2_key`, `household_id` — MUST call
  `invalidateProfileCache(env.KV_CACHE, userId)`. Gate columns (`role`,
  onboarding/deletion) are correctness-critical; cosmetic columns tolerate the
  5-min TTL but should still bust. (Detail: [specs/auth-and-sessions.md](specs/auth-and-sessions.md).)
- **Category-cache invalidation.** After any create/update/delete/archive of a
  category, call `invalidateCategoriesForUser(userId, env)` (KV `categories:<userId>:v4`,
  in [lib/categories-cache.ts](lib/categories-cache.ts)).
- **Archived categories resolve, never offer (2026-06-12).** The categories
  cache (v4) INCLUDES archived rows: id→name/icon resolution for historical
  transactions must keep working after an archive, or every old transaction
  in that category renders "Uncategorized" (the 2026-06-12 incident). Surfaces
  that OFFER categories (pickers, budget add, AI prompt lists, NEW-transaction
  AI/rule candidate queries) filter to active via `pickerCategories()` /
  `getActiveCategoriesForScope()` (web) or `!c.archivedAt` (mobile). Never
  build an id-lookup map from an active-only list.
- **Dashboard-aggregate cache invalidation.** The dashboard's 6-month cash-flow
  trend + prior-3-month category spend are KV-cached (household-scoped,
  month-keyed, 6h TTL, in [lib/dashboard-agg-cache.ts](lib/dashboard-agg-cache.ts))
  and read by [app/(app)/app/page.tsx](app/(app)/app/page.tsx). Any path that
  adds/edits/deletes/recategorizes/splits a transaction (incl. a Plaid sync that
  lands new/changed rows) MUST bust them. They're folded into
  `invalidateRecurringCaches(userId, env)` ([lib/recurring.ts](lib/recurring.ts)),
  so that one call busts both — every transaction-write web Server Action + the
  Plaid sync/backfill paths already do. Convention (matches the recurring
  caches): web actions bust eagerly; the mobile `/api/*` mutation path relies on
  the 6h TTL.
- **Wealth-building cache invalidation.** The "money moved toward your future"
  rollup (saving + investing `flow_role` transfers) is KV-cached (household-
  scoped, 1h TTL, in [lib/wealth-building.ts](lib/wealth-building.ts)), read by
  the dashboard + `/api/wealth-building`. A transaction write busts it via
  `invalidateRecurringCaches` (folded in); a category `flow_role` change busts it
  via `invalidateCategoriesForUser` (folded in) — so the same two helpers you
  already call for those mutations cover it.
- **Sponsored-seat coverage (2026-06-12).** Coach plans include sponsored
  client seats (10/30/50; overage $10/seat via `PADDLE_COACH_SEAT_PRICE_ID`).
  `sponsored_seats` (compound-core, migration 0100) is a THIRD gate source in
  `gateForApp` (after coach + household bundles) with a 14-day grace after
  revoke/lapse. Every sponsorship status change MUST call
  `invalidateGateCache(env.KV_CACHE, clientUserId)`; coach-sub status changes
  must also call `invalidateSponsoredClientGates(coachId)` (the billing webhook
  does). Rows are never deleted (revoke/lapse stamp `ended_at`); within the
  included allotment the billing provider is never touched — only overage syncs a seat-item
  quantity (`syncSeatOverage`). Stable codes in `SPONSORSHIP_ERROR_CODES` —
  never rename. Detail: [specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md)
  §Sponsored seats.
- **Coach-directory cache invalidation.** GET `/api/coaches/directory` results are
  KV-cached shared across users (non-personalized payload, ~10min, keyed by
  specialty/cursor/limit, in [lib/coach/directory-cache.ts](lib/coach/directory-cache.ts)).
  Call `invalidateCoachDirectoryCache(env)` after any change to directory
  eligibility — application approval + `is_accepting_clients` toggle already do.
- **AI opt-out flag.** `profiles.ai_opt_out` (migration 0090) backs the Privacy
  Policy's "opt out of AI processing" right. Any NEW AI surface that puts a
  user's transaction/budget data into a prompt or embedding MUST check
  `isAiOptedOut` ([lib/ai/opt-out.ts](lib/ai/opt-out.ts)) and serve its
  deterministic fallback. Gate map + rationale: [specs/ai-features.md](specs/ai-features.md).
  Admin toggles it from `/admin/users` (audited).
- **API error shape.** All NEW `/api/*` routes MUST return `{ error, code?, issues? }`
  via the `apiError()` helper in `lib/api-error.ts`. The wire shape is pinned
  by `apiErrorResponseSchema` in [lib/api/errors.ts](lib/api/errors.ts) (Gap 7),
  which also holds the stable method-system + household-invite code constants —
  codes are part of the mobile contract, never rename one. Migration of the legacy
  routes is incremental — convert as you touch them (14 remain as of 2026-06-09;
  see docs/codebase-audit-2026-06-09.md §1.4 — webhooks/beacons stay bespoke).
- **Method-system error states (Gap 7).** Shared error UI lives in
  `components/errors/` (MethodNotSetError, AIUnavailableCard,
  SetupIncompleteSection, HouseholdInviteError, CoachManagedMethod,
  TemplateUnavailable, SetupExpired) — plain-English headline, clear next
  action, never a stack trace or code slug. Sentry grouping for AI/method
  failures is per-METHOD via the `fingerprint: string[]` log field
  (`['ai_summary_failure', method]`, `['method_not_implemented', method]`,
  `['ai_confidence_degradation', method]`). Full state→UI→Sentry table:
  [specs/budget-methods.md](specs/budget-methods.md) §Error states.
- **User-facing error copy lives in [lib/errors/messages.ts](lib/errors/messages.ts).**
  Never return a raw provider/D1 error (`err.message`) or a code slug
  (`insert_failed`) to a user — log the detail, return a constant. Messages
  follow *what happened → what it means → what to do*. Inventory:
  docs/error-inventory-2026-06-09.md. (Plaid-code-specific copy stays in the
  `USER_MESSAGES` map in `lib/plaid.ts`.)
- **Product analytics via `track()` ([lib/analytics/track.ts](lib/analytics/track.ts)).**
  New meaningful user actions get a `CompoundEvent` + a `track()` call at the
  shared seam (lib helper where both web action + REST mirror pass through).
  Never await it; never include PII (email/name/IP/merchant). Blob slots
  blob1–blob4 are position-frozen (dashboards query them); new dimensions are
  APPENDED (planTier = blob5). Event→call-site map: docs/product-analytics.md.
  **Method-aware events** (dotted names, e.g. `onboarding.method_selected`) go
  through `trackEvent()` in [lib/analytics/events.ts](lib/analytics/events.ts)
  (Zod-validated payloads) — never through `track()` directly; free-text user
  content (fund/group names) is allowlisted against the presets in
  `lib/budget-methods/defaults.ts` or sent as `"custom"`. Dashboard SQL
  builders: `lib/analytics/queries.ts`.
- **`category.kind` vs `flow_role`.** `kind` ('expense'|'income'|'transfer'|'reward'|'interest')
  is the cash-flow axis every savings-rate / safe-to-spend / cash-flow aggregate
  keys off via `transferExclusionClause`. `flow_role` ('saving'|'investing'|'debt_paydown'|null)
  is an orthogonal reporting tag NO aggregate reads. A category that moves money
  toward saving/investing MUST be `kind='transfer'` AND may carry a `flow_role` —
  setting `flow_role` without `kind='transfer'` makes savings-rate double-count it
  as spending (the migration-0060 bug). (Detail: [specs/transactions-and-categorization.md](specs/transactions-and-categorization.md).)
- **Budget methods are first-class.** Never assume the three-bucket method.
  Method-specific fields go in the `method_data` JSON column on
  `budget_setup`; queryable shared concepts (sinking funds, fixed bills,
  zero-based categories) get their own tables. Client-facing copy is
  methodology-neutral by default (method-internal terms are fine inside that
  method's own flows), and the trademarked name "Plan Ahead Method"
  (Financial Coach Academy) NEVER appears in client-facing UI or email —
  coach outreach materials only. The three-bucket palette (teal = fixed,
  amber = day-to-day, coral = sinking funds) is that method's own — don't
  reuse it elsewhere. Sprint 2 rules (detail: [specs/budget-methods.md](specs/budget-methods.md)):
  - **Method resolution is centralized.** Always use
    `resolveClientBudgetMethod` ([lib/budget-methods/resolve.ts](lib/budget-methods/resolve.ts)).
    Never query `budget_setup.budget_method` directly from feature code —
    the resolved method considers coach overrides
    (`coach_connections.budget_method` → own setup row → coach default).
  - **Income resolution is centralized (2026-06-12).** Every method's
    effective monthly income resolves at READ time
    ([lib/budget-methods/income.ts](lib/budget-methods/income.ts)): the
    declared profile take-home (`profiles.monthly_income_cents`,
    household-SUMMED across members) wins over
    `budget_setup.monthly_income_cents`. `dbGetBudgetSetup` (and the coach
    roster batch read) apply the overlay — `BudgetSetupRow.monthlyIncomeCents`
    is always the EFFECTIVE income, `incomeSource` says which won, and the
    income-derived method_data views (PYF target/available-to-spend,
    envelope unfunded) are recomputed in it. Never read
    `budget_setup.monthly_income_cents` raw from feature code, and never
    write an overlaid value back. When `incomeSource === 'profile'` the
    budget income editors render read-only (PATCH
    /api/settings/budget/income → 409 `income_synced`) — income is edited
    on the profile. Detail: [specs/budget-methods.md](specs/budget-methods.md)
    §Invariants → Income resolution.
  - **Pages frame around the method via `getMethodPageContext` / `framedMethod`**
    ([lib/budget-methods/page-context.ts](lib/budget-methods/page-context.ts))
    — budget, transactions, ask, reports, analytics, forecast, goals, bills,
    settings all render method-aware (2026-06-12; full surface table:
    [specs/budget-methods.md](specs/budget-methods.md) §Method-aware page
    surfaces). Framing applies to COMPLETED setups only and is best-effort
    (failure → generic page). The PYF budget page REPLACES the envelope UI;
    envelope math itself never changes (threshold-alert mirror). New
    method-framing wire fields are always `.optional()`.
  - **A household shares ONE budget (Gap 2).** Budget-method surfaces resolve
    WHOSE budget the viewer sees via `getBudgetView` / `getBudgetOwnerId`
    ([lib/budget-methods/household.ts](lib/budget-methods/household.ts))
    BEFORE reading `budget_setup` or method tables — a household member
    without their own active setup follows the owner's budget ("partner
    view"). Partner view is read-plus-categorize: mapping writes persist
    under the OWNER's user_id; method-defining writes (method change,
    onboarding, targets) are owner-only — guard new write routes with
    `requireBudgetOwner` (403, stable code `owner_only`). Coaches see one
    client card per household; `household_partner_of_client` blocks
    duplicate invites. Detail: [specs/budget-methods.md](specs/budget-methods.md).
  - **Coach default method change does NOT cascade.** Existing clients keep
    their assigned method; only new invites (which snapshot
    `coach_settings` into `client_invitations`) and new direct signups
    inherit the change.
  - **Method-aware dashboard components live in
    `components/dashboard/[method]/`.** New methods add a folder and
    register where the dashboard branches — no method-specific logic in
    shared components.
  - **Workers AI prompts are versioned per method** (zero-based:
    `lib/budget-methods/zero-based/prompts.ts`). One template file per
    method — never a mega-prompt that branches inside.
  - **AI mapping confidence threshold is 0.7** (zero-based categories AND
    50/30/20 buckets) — below it transactions stay uncategorized for manual
    review; at/above it they're written as `source='ai'` so coaches can
    spot model-assigned rows. Manual always wins.
  - **Manual mapping assigns learn a merchant rule** (migration 0097,
    `method_mapping_rules`, all four mapping-based methods): the
    `/api/<method>/mappings` POST upserts a rule (last-write-wins) and
    back-applies it CURRENT-MONTH only; every `mapUnmapped*` replays rules
    BEFORE the AI batch as `source='rule'` (no model — runs even for
    AI-opted-out users). A rule whose target is soft-deleted/archived is a
    non-match that falls through to AI — never auto-deleted, never
    auto-healed. Detail: [specs/budget-methods.md](specs/budget-methods.md)
    §Mapping rules.
  - **"Everything-store" merchants never auto-map (migration 0105,
    2026-06-18).** Amazon/eBay/Etsy/Walmart/Target (default
    `isMultiCategoryRetailer` in [lib/merchants/variable-spend.ts](lib/merchants/variable-spend.ts))
    sell across too many categories for any single target to be right, so
    they're EXCLUDED from auto-mapping: every `mapUnmapped*` filters them via
    `partitionAbstained` before rules/links/AI, AND
    `dbLearnMappingRuleAndBackApply` refuses to learn/back-apply for them — a
    manual assign stays put but teaches nothing. Users override the list
    per-merchant via `merchant_automap_overrides` (owner-scoped), resolved in
    [lib/budget-methods/merchant-automap.ts](lib/budget-methods/merchant-automap.ts)
    (`(defaults ∪ abstain) − auto`); managed at Settings → Auto-Categorization
    (web + mobile). The LEDGER-category learner
    [dbLearnCategoryRuleAndBackApply](lib/mutations/category-rule-learn.ts)
    also refuses a blanket `category_rule` for the hardcoded everything-store
    list (returns `false`; web hides the "Apply to all" offer, mobile copy says
    variety stores are skipped) — but that path keys off the DEFAULT list only,
    not the per-user override table (which governs the budget-bucket layer).
    Detail: [specs/budget-methods.md](specs/budget-methods.md)
    §Merchant auto-map overrides.
  - **Category links are the single-dropdown unification** (migration 0098,
    `method_category_links`): an EXPLICIT ledger-category→bucket link
    (created only via the chip/card's post-assign "Always put <category> in
    <bucket>" offer — never learned silently; a category is broader than a
    merchant) makes a category pick also assign the bucket on BOTH
    category-change write paths, and replays in `mapUnmapped*` after
    merchant rules, before AI (`source='rule'`). Back-apply is
    current-month, UNMAPPED-only. Detail:
    [specs/budget-methods.md](specs/budget-methods.md) §Category links.
  - **Feature flags for budget methods are GONE** (Sprint 5): the
    `flag:budget_methodology_*` KV kill-switches were removed and all six
    methods ship live. Do not add new feature flags for budget-method
    features — use `coach_settings.allow_client_choice` and
    `coach_connections.budget_method` for access control where needed.

  Sprint 3 rules (detail: [specs/budget-methods.md](specs/budget-methods.md) +
  [specs/ai-features.md](specs/ai-features.md)):
  - **AI summaries live in `lib/ai/summaries/[method]/`.** Adding a method
    means adding a folder with the four standard generators (session-prep,
    spending-summary, anomaly-narration, re-engagement) and registering it
    in `router.ts`. The router handles dispatch — feature code calls the
    public API (`generateSessionPrep` / `generateSpendingSummary` /
    `generateAnomalyNarration` / `generateReengagement` in
    `lib/ai/summaries/index.ts`) only, never a method folder directly.
  - **Output shapes are method-agnostic.** All session preps return
    `SessionPrepOutput`, etc. Method-specific styling lives in the prompt,
    not the type system.
  - **Percentages are stored as integers.** Use `Math.round()` before
    persisting; the 50/30/20 split must sum to exactly 100 (stable code
    `percentages_invalid`). Float arithmetic at the API boundary is
    forbidden.
  - **$ amounts are derived from percentages at read time.** Don't cache
    computed amounts in the database — recompute from
    `monthly_income_cents` and the stored percentages
    (`fiftyThirtyTwentyTargetCents`).
  - **Method badge in AI-generated UI.** Any UI that displays AI-generated
    summaries must show which method the summary is using (e.g. the
    session-prep slide-over badge) — prevents coach confusion when
    reviewing clients across methodologies.

  Sprint 4 rules (custom coach-defined method — detail:
  [specs/budget-methods.md](specs/budget-methods.md)):
  - **Custom clients run on `template_snapshot`, never the live template.**
    `custom_method_client_setup.template_snapshot` is a JSON copy taken at
    setup time; coach template edits do NOT cascade to existing clients.
    Per-client overrides (`POST .../custom-template-override`) rewrite that
    client's snapshot only — the global template stays unchanged.
  - **Color ramp changes DO cascade** — the one exception to the snapshot
    rule. Color is purely visual, read live by bucket id
    (`bucketsWithLiveColors`), and can't break categorization.
  - **Custom buckets are archived, never deleted, once mapped or targeted
    (Gap 11).** Soft-delete only; historical transaction mappings and client
    targets must stay valid ("Archived bucket" label). Removing a bucket
    clients actively use is a two-step confirm (409 `buckets_in_use` →
    re-POST with `acknowledge_removals: true`).
  - **Snapshot divergence is surfaced, never auto-healed (Gap 11).** Stale =
    a template-origin snapshot bucket no longer active on the live template
    (`lib/budget-methods/custom/snapshot-validation.ts`; override-added
    buckets are never stale). Custom dashboard shows an informational banner
    (`staleBucketCount`, never blocks); a custom restore needs `force: true`
    after a 409 `stale_buckets`. No auto-remap, no auto-resnapshot.
  - **Custom AI categorization is fully dynamic per client.** Prompts
    include the snapshot buckets' names + descriptions + examples
    (`lib/budget-methods/custom/prompts.ts`). Test with edge cases:
    abstract names ("Joy fund"), no examples, non-English names.
  - **Custom confidence threshold is 0.7 default, 0.8 when the bucket has
    no example transactions** — compensates for the harder categorization
    with less context. Near-misses are logged for threshold tuning.
  - **Custom availability gates on the coach template:** an active coach
    connection whose coach has an active template
    (`coachHasActiveCustomTemplate` / `customAvailableForClient`) — the only
    remaining availability gate now that the KV flags are gone.

  Sprint 5 rules (customer-initiated method change — detail:
  [specs/budget-methods.md](specs/budget-methods.md)):
  - **Active setup = `budget_setup WHERE archived_at IS NULL AND
    cancelled_at IS NULL`.** Every user-visible `budget_setup` read requires
    BOTH filters (`cancelled_at` is the Gap-5 subscription-cancellation
    stamp, migration 0092). One current row per user is enforced by a
    partial unique index on `archived_at IS NULL` only — a cancelled row
    deliberately keeps the slot, so SLOT-management writes (the upsert's
    `ON CONFLICT(user_id) WHERE archived_at IS NULL`, method-change's
    active-row lookup) filter on `archived_at` alone.
  - **Method changes archive, never delete.** The `archived_at` +
    `archived_reason` ('method_change' | 'coach_reset' | 'user_request' |
    'abandoned') pattern is the only acceptable way to retire a setup. Hard
    deletes on `budget_setup` are forbidden; the method's raw-data tables
    (fixed_bills, sinking_funds, zero_based_categories, 50/30/20 categories,
    custom snapshots, envelope_buckets + envelope_ledger, mappings) are never
    touched by a change. Shared
    orchestration: [lib/budget-methods/method-change.ts](lib/budget-methods/method-change.ts).
  - **Returning to a method must keep transactions stuck to the structure
    (2026-06-22).** A *fresh re-onboard* (user re-runs the onboarding screen
    instead of restoring) hits the id-keyed clean-replaces
    ([dbReplaceEnvelopes](lib/budget-methods/envelope/setup.ts) /
    [dbReplaceZeroBasedCategories](lib/budget-methods/zero-based/setup.ts)),
    which now **RECONCILE BY NAME** — a same-named bucket/category reuses its
    existing id (soft-deleted rows revived) so mappings, envelope carries,
    `method_mapping_rules`, and `method_category_links` stay bound; dropped
    names are deleted and their dangling rules/links pruned in the same batch
    (`pruneOrphanMappingTargetsStmts`). A blind delete+re-insert here was the
    incident cause: regenerated ids orphaned every learned rule/link (target
    pointed at the dead bucket → "dead target → AI fallthrough" → AI re-guessed
    gas/electric → Entertainment). Pure planner + contract:
    [lib/budget-methods/structure-reconcile.ts](lib/budget-methods/structure-reconcile.ts);
    detail [specs/budget-methods.md](specs/budget-methods.md) §Returning to a
    method. `fifty_thirty_twenty` (literal targets) + `custom` (template-stable
    snapshot ids) are immune by construction — don't add reconcile to them.
  - **Restore is an un-archive operation.** It clears `archived_at` on the
    target row and soft-archives the current incomplete row as 'abandoned'.
    No data migration, no re-onboarding. Only `archived_reason =
    'method_change'` + completed setups are client-restorable — restoring a
    'coach_reset' would bypass the coach's decision (403 `not_restorable`).
    Setups archived **more than 12 months ago are expired** (Gap 7): no
    restore offer, direct POST → 403 `setup_expired`, "start fresh" only.
  - **`budget_method_history` is append-only.** Never update or delete its
    rows — it is the complete record of every method change (and restore:
    `from_method` NULL) for support and analytics.
  - **Gap-period transactions need review after a restore.** Transactions
    dated between the archive and the restore are mapped (if at all) under
    the abandoned method's categories. They're flagged for review via the
    `gap_review_from/to` marker in method_data (dismissible dashboard hint)
    — never remapped automatically.

  Sprint 6 rules (Pay Yourself First — detail:
  [specs/budget-methods.md](specs/budget-methods.md)):
  - **PYF has no transaction categories.** Never try to assign category
    metadata to transactions for PYF users — the simplicity is intentional.
    Vectorize metadata for PYF transactions has `bucketOrCategory: null`
    (explicit case in [lib/budget-methods/mapping.ts](lib/budget-methods/mapping.ts)).
    Corollary: any per-CATEGORY system surface must method-gate PYF out, or
    it names a category the user can't see. The post-sync spending-anomaly
    detector ([lib/anomaly-spending.ts](lib/anomaly-spending.ts)) skips PYF
    entirely (same `framedMethod` gate as threshold-alerts; PYF's spending
    heads-up is its available-to-spend pace alert) — was a method-blind gap
    that emailed PYF users "Gym is up 268%" until 2026-06-22.
  - **Savings transfer detection is best-effort.** Never treat a
    non-detected transfer as confirmed missing. The copy is "not yet
    recorded", not "not done" — the client may save to an unconnected
    account; no connected savings account is the distinct 'untrackable'
    state ("status unknown").
  - **PYF is the on-ramp method.** The 60-day upgrade prompt (KV
    `pyf_upgrade_prompt_dismissed:<userId>`, dismiss is forever) and the
    `pyf.method_upgraded` event are the key signals for validating the
    graduation thesis. Don't remove them without discussion.
  - **Available-to-spend is always `income − savings_target_cents`.** Never
    subtract anything else from it — no bills, no fixed expenses; that would
    change the method's character. If a client asks why their fixed bills
    aren't subtracted: that's the method — savings come out first, bills
    come out of the "available" amount, and that's fine. Both derived
    `method_data` values (`savings_target_cents`,
    `available_to_spend_cents`) are RECOMPUTED on every save — never trust
    a stale derived value.

  Sprint 7 rules (Envelope — detail:
  [specs/budget-methods.md](specs/budget-methods.md) §Envelope):
  - **Negative carry rolls forward — strict semantics.** An overspent
    envelope starts the next month in the hole (`carry_in_cents` may be
    negative). No floor-at-zero softening, ever — it would destroy the
    method's disciplinary signal.
  - **`carry_out` is never stored.** Always derived: `funded + carry_in −
    netSpend(month)` from live mapped transactions (refunds netted,
    transfer-excluded). Never persist a computed envelope balance anywhere.
  - **The month roll is lazy — there is NO cron.** `ensureEnvelopeMonth`
    ([lib/budget-methods/envelope/setup.ts](lib/budget-methods/envelope/setup.ts))
    materializes `envelope_ledger` rows on first read of a month
    (INSERT OR IGNORE, race-safe), walking back ≤12 months; `carry_in` is a
    snapshot NEVER recomputed after roll (back-dated edits don't ripple —
    surfaced, never auto-healed). Funding edits affect FUTURE months only.
  - **Envelopes are soft-deleted post-setup** (`deleted_at`); the onboarding
    clean-replace (which drops ledger + mappings) is rejected with 409
    `already_complete` once the setup is complete.
  - **Adding a method to `BUDGET_METHODS` now requires a CHECK rebuild
    migration** — migration 0095 rebuilt budget_setup / coach_settings /
    coach_profiles to widen the budget_method CHECKs (and retroactively fixed
    the Sprint-6 gap where 'pay_yourself_first' was never added to any CHECK,
    making PYF setup INSERTs fail at the DB level).

  Gap 13 rules (post-setup target edits — inline ON the method dashboards on
  /app/budget via their `canEdit` prop: per-line edit/delete + an add
  affordance at the top of each list; owner-only, and only on /app/budget —
  the home-page renders stay read-only. The income card + partner/custom
  notices remain in `components/budget/targets/BudgetTargetsSection`; the
  standalone `*TargetsEditor` components were folded into the dashboards and
  deleted 2026-06-12. The old /app/settings/budget route redirects there.
  Detail: [specs/budget-methods.md](specs/budget-methods.md) §Budget targets
  editor):
  - **Zero-based categories are soft-deleted post-setup** (migration 0094
    `deleted_at`) — never hard-delete one outside the onboarding
    clean-replace; mappings stay in place and the spend aggregation reads
    transactions mapped to a deleted category as unmapped (needs review).
    Every `zero_based_categories` read filters `deleted_at IS NULL`.
  - **"Move money" is not built.** `zero_based_categories.monthly_budget_cents`
    is the standing monthly target. There is no per-month override layer yet.
    When users request mid-month reallocation, build
    `zero_based_monthly_allocations` as a separate table — never overwrite
    the standing budget to handle a one-month adjustment.
  - Post-setup edits allow an UNBALANCED zero-based budget (advisory "left
    to assign" only) — the assigned-equals-income invariant is
    onboarding-only.

  Gap 5 rules (cancellation/churn/reactivation — detail:
  [specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md)):
  - **Cancellation stamps, never deletes.** `customer.subscription.deleted`
    runs `applyCancellationLifecycle`
    ([lib/billing/cancellation-lifecycle.ts](lib/billing/cancellation-lifecycle.ts)):
    `budget_setup.cancelled_at` stamped, method snapshotted to
    `profiles.last_active_method`, coach connection soft-paused
    (`coach_connections.inactive_at`), coach + household members emailed. NO
    method-data rows are ever deleted on cancellation.
  - **Reactivation restores within 12 months** (`RESTORE_WINDOW_DAYS`):
    cancelled→active/trialing transition clears `cancelled_at`, bumps
    `profiles.reactivated_at`/`reactivation_count` (24h dashboard
    welcome-back banner + Plaid-reconnect prompt), un-pauses the coach
    connection. Past 12 months the setup archives as `'expired'` and the
    user re-onboards fresh.
  - **Gated cancelled users land on `/app/reactivate`** (always-allowed),
    not the billing wall; the pre-cancellation screen is
    `/app/settings/cancel` (what's lost / what's kept — no dark patterns).
  - **Re-engagement emails are cron-driven** (winback day 1/7/30; day 7 is
    AI-personalized from stored method_data, gated on `ai_opt_out`) — never
    enqueue scheduled emails from the webhook; the cron's candidate scan is
    what suppresses resubscribed/unsubscribed users.
- **Budget-threshold alerts must match the budget page's envelope math.** The
  proactive alert detector ([lib/budget/threshold-alerts.ts](lib/budget/threshold-alerts.ts),
  called from `incrementalSync`) MUST compute the envelope as `amount_cents +
  rollover_cents` with the same exclusions + refund-netting as
  [app/(app)/app/budget/page.tsx](app/(app)/app/budget/page.tsx), or the push
  contradicts the on-screen row.
  **One-off exclusion (2026-06-12):** every budget-JUDGMENT spend aggregation
  (all six method `compute*SpendForUsers` helpers + envelope carry math, the
  budget page + GET /api/budget, threshold alerts, wins detector, AI summary
  spend lines) uses `budgetSpendExclusionClause`
  ([lib/categories/system.ts](lib/categories/system.ts)) — transfers AND
  user-flagged one-offs (`excluded_from_rate = 1`) — never bare
  `transferExclusionClause`. Charts/analytics/cash-flow/income keep counting
  one-offs. **Envelope exception — "explicit mapping wins" (2026-06-16):**
  the envelope method's spend helpers (`computeEnvelopeSpendForUsers` +
  `netSpendByMonthEnvelope`, [lib/budget-methods/envelope/setup.ts](lib/budget-methods/envelope/setup.ts))
  apply the exclusion ONLY to the UNmapped review queue — a transaction the
  user EXPLICITLY maps to an envelope counts toward it regardless of category
  `kind` or the one-off flag, so saving/investing envelopes (which are by
  definition `kind='transfer'`) actually show their spend. The exclusion still
  governs which unmapped rows auto-surface for assignment (never transfers/
  one-offs — that was the 2026-06-12 AI mis-mapping incident).
  (Detail: [specs/transactions-and-categorization.md](specs/transactions-and-categorization.md)
  + [specs/budget-methods.md](specs/budget-methods.md) §Invariants + §Envelope.) Gating + the configurable warning % live in
  `notification_preferences` (`inapp_budget_alerts_enabled`,
  `budget_alert_threshold_pct`); dedup is `budget-<tier>-<categoryId>-<YYYY-MM>`.
  **PYF exception (2026-06-12):** a completed Pay Yourself First setup gets
  ONE available-to-spend pace alert per tier per month instead (dedup
  `budget-<tier>-pyf-<YYYY-MM>`, same prefs, same PYF-dashboard spend
  helper) — envelope alerts would contradict the envelope-less PYF budget
  page. (Detail: [specs/budgets-goals-debts.md](specs/budgets-goals-debts.md)
  + [specs/budget-methods.md](specs/budget-methods.md) §Method-aware system
  surfaces.)
- **`audit_log` is append-only — never delete or edit interior rows.** The log is
  hash-chained and a break is a SEV-1 tamper signal. The product deletion flow
  intentionally retains `audit_log` (it is NOT erased per-user); never run a manual
  `DELETE FROM audit_log` to scrub a user, and never "fix" a broken chain by
  recomputing hashes (that launders evidence). A legally-compelled erasure that
  removes a parent is documented by registering the exact (orphanId,
  deletedParentHash) pair in [lib/audit-known-breaks.ts](lib/audit-known-breaks.ts)
  — the verifier forgives that pair for the missing-parent case ONLY. (Cause of the
  2026-06-04 GDPR-purge chain break; detail: [specs/security.md](specs/security.md)
  + [specs/data-lifecycle-and-retention.md](specs/data-lifecycle-and-retention.md).)
- **Web ↔ Mobile parity.** See the top-of-file rule — every web change is mirrored
  to the mobile REST surface + app, or explicitly deferred with a note.
- **Docs & specs never lag code.** See Development Guidelines below.

**Known issues:**
- **Next.js 16.2.6 `isAbsoluteUrl` browser hydration.** Every page load emits
  `TypeError: (0 , _utils.isAbsoluteUrl) is not a function` from
  `next/dist/client/app-dir/link.js` in the browser bundle — a CJS lazy-getter
  init race against the first `<Link>` render (likely a webpack circular dep).
  Server-side the export resolves fine. In dev this triggers React's
  "unrecoverable error" full-reload path, which can prevent client `onSubmit`
  handlers (login/signup) from attaching after hydration. Workaround: test auth
  flows in a production build (`npm run preview`) where the bundle differs; watch
  the Next changelog for a patch-level fix before relying on dev auth behavior.
  **Sentry cost note (2026-06-24):** this error is filtered via `ignoreErrors`
  in `lib/sentry-config.ts` (`/isAbsoluteUrl is not a function/`) so the
  per-page-load browser throw can't flood the Sentry event quota — remove the
  filter once the underlying Next bug is patched.

---

## Environment Variables

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=          # Server-side only — never expose to client

# Plaid
PLAID_CLIENT_ID=
PLAID_SECRET=
PLAID_ENV=                          # production (not sandbox)
PLAID_WEBHOOK_SECRET=
PLAID_COST_PER_ACCOUNT=             # USD per active CONNECTED ACCOUNT per month (Plaid 2026 model). Default 0.30. Legacy PLAID_COST_PER_ITEM is still read as fallback.
PLAID_COST_REFRESH_PER_CALL=        # USD per /api/plaid/refresh-balance call. Default 0.12.
PLAID_INVESTMENTS_ENABLED=          # "true" enables the Investments Holdings product (~$0.18/connected investment account/mo). Gated in lib/plaid/investments.ts. Prod=true, dev=false (set in wrangler.jsonc + wrangler.consumer.jsonc). DOUBLE-GATED by Compound Plus (2026-06-24): `syncInvestmentHoldings` no-ops for a base-tier owner even when the flag is on, so live holdings only bill for Plus subscribers (base keeps balances + manual holdings).
PLAID_RECURRING_ENABLED=            # "true" enables the Recurring Transactions stream product (~$0.15/connected account/mo, ON TOP of transactions). The SINGLE choke point is syncRecurringStreams (lib/plaid/recurring.ts) — every caller (initial-link queue, RECURRING_* webhook, onboarding workflow, manual /api/plaid/recurring/sync) routes through it, so the flag covers them all. PROD=true (the streams enrich bill detection: early new-subscription detection, exact next-charge dates/amounts, cross-bank patterns, "looks cancelled" signals — the heuristic in lib/recurring.ts is the graceful fallback), dev=false (sandbox). NOTE: prior to 2026-06-24 the gate was documented but never actually CHECKED, so the product billed unconditionally with no off-switch; the gate is now real, so this is the kill switch if per-account cost grows — flip BOTH workers' values together.
PLAID_MAX_HOUSEHOLD_ACCOUNTS=       # Hard cap on connected accounts per HOUSEHOLD, enforced at /api/plaid/exchange (403, stable code `account_cap_reached`). Default 20 (≈ per-household Plaid breakeven: ~$0.49/account/mo × 20 ≈ the ~$10.90 net per $12 sub). A household shares ONE sub but bills per connected account, so this is an abuse/runaway backstop set AT breakeven — worst case ~break-even, never a loss. The durable fix for large legit households is per-seat household pricing (not built yet). The cost-alert cron EMAILS at >20/household (early warning) and on negative margin (checkHouseholdMargin); this is the hard stop. Related: `/api/plaid/exchange` also soft-blocks a link that FULLY duplicates a household member's existing account (same institution + mask, non-disconnected) with `409 household_duplicate` + a "Connect anyway" (`confirmDuplicate:true`) override — stops redundant Plaid cost AND transaction double-counting; pre-existing dupes surfaced by `detectHouseholdDuplicateAccounts` (cost-alerts cron → `plaid_orphaned_items` `household_duplicate`), never auto-revoked. Detail: specs/plaid-integration.md.
PLAID_DORMANT_PRUNE_ENABLED=        # Consumer worker. Weekly dormant-account sweep (src/workers/cron/dormant-accounts.ts) targets connections stuck in `needs_reauth` >90d on ACTIVE subs — billed but yielding no fresh data. DETECT-ONLY by default (surfaces to /admin/orphaned-items as status `dormant_reauth`, no email/no disconnect). Set "true" to ALSO send the user a one-time reconnect-warning email (14d grace) before admin-confirmed revoke. Distinct from the entitlement reaper (churned users) + stale-items (inactive users). Default off.
NET_REVENUE_PER_SUB_USD=            # Consumer worker (optional). Net monthly revenue per consumer sub after processor fees, used as the margin denominator by cost-alerts.ts checkHouseholdMargin (estimated Plaid $/household ÷ this → flags margin-negative households). Default 10.90 (~$12 − Paddle).

# Encryption
DATA_ENCRYPTION_KEY=                # AES-256 key (64 hex chars) — generate with: openssl rand -hex 32. Code reads DATA_ENCRYPTION_KEY (see lib/encryption.ts); optional DATA_ENCRYPTION_KEY_V<N> + ENCRYPTION_KEY_VERSION support key rotation.

# Sanity
NEXT_PUBLIC_SANITY_PROJECT_ID=
NEXT_PUBLIC_SANITY_DATASET=
SANITY_API_TOKEN=

# App
NEXT_PUBLIC_APP_URL=
ADMIN_ALERT_EMAIL=
HEALTH_CHECK_SECRET=                # Random 32+ char token — uptime monitor and CI send this as x-health-token. Generate with: openssl rand -hex 32. Must also be set as a GitHub Actions repository secret of the same name.
JOBS_TRIGGER_SECRET=                # Bearer token for /api/jobs/reconcile + /api/jobs/process. Set as a wrangler secret on BOTH the main worker and the consumer worker (consumer uses it to call the main worker's reconcile route via MAIN_APP service binding). `openssl rand -hex 32`.
MAINTENANCE_BYPASS_TOKEN=           # Token to bypass maintenance mode via ?mic-bypass=<token>. Sets a 24h HttpOnly cookie. `openssl rand -hex 32`.
ADMIN_EMAIL=                        # Email of the single platform admin. /admin/* is gated by this AND role='admin'.
ALLOW_DEV_OUTBOUND=                  # Escape hatch to re-enable outbound email + native push on a DEPLOYED non-prod (dev) worker. Default OFF: suppressOutboundMessaging() (lib/prod-guard.ts) suppresses ALL transactional/marketing email (trackedSend on the main worker + the consumer's sendQueuedEmail Resend call) AND FCM push (dispatchPushIfTokens, both workers) whenever ENVIRONMENT is set and ≠ production — so only prod ever reaches real inboxes/devices. Set "true" on the dev worker to test a send end-to-end. Does NOT affect Supabase magic-link/OTP auth mail (sent by Supabase, not trackedSend) — dev sign-in always works. Jest/local (ENVIRONMENT unset) and prod are unaffected.
SIGNUPS_ENABLED=                    # Pre-launch gate for self-serve account creation (consumer signup + coach application). "true"/"1"/"yes" = open; any other explicit value = closed. UNSET = open everywhere EXCEPT production (keyed off ENVIRONMENT, like the env schema) so dev/CI/jest/seed are unaffected while the prod worker is closed by default. Enforced server-side in lib/signups.ts (requestSignupMagicLink, signupWithPassword, submitCoachApplyForm + submitCoachApplication backstop); /signup, /coaches/apply, and the homepage hero render a "coming soon" state when closed. Set SIGNUPS_ENABLED=true on the prod worker to launch (no code deploy).
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY= # Stable Server-Action ID/closure-encryption key. Next.js BASE64-DECODES it (atob) and imports as a raw AES-GCM key, so it MUST be base64 of 32 random bytes — `openssl rand -base64 32` (~44 chars). NOT a 64-char hex string: hex base64-decodes to 48 bytes (384 bits) and importKey throws "DataError: Imported AES key length ... provided 384" at render time on any page with a closure-binding Server Action (2026-06-11 /admin/coaches/[coachId] incident). Same value MUST be set at BUILD time (CI secret + local .env.local) AND on the main worker runtime, or action IDs diverge ("Failed to find Server Action"). Rotate only on a security incident.
TURNSTILE_SECRET_KEY=               # Cloudflare Turnstile secret. Verification fails CLOSED if missing/misnamed (incl. deployed dev). Required in prod by schemas/env.ts.
NEXT_PUBLIC_TURNSTILE_SITE_KEY=     # Matching client widget key. Empty/unset disables the widget (dev); the client then sends the sentinel captchaToken="dev", which the server rejects in prod.
SESSION_TIMEOUT_SECRET=             # HMAC key for the `mic-activity` idle/absolute session-timeout cookie (lib/session-timeout.ts). If UNSET the timeout check is BYPASSED — must be set in prod. `openssl rand -hex 32`.
STEP_UP_SECRET=                     # HMAC key for the `mic-mfa-step` step-up cookie (lib/mfa/step-up.ts) gating destructive actions (account delete, MFA/recovery changes, session revoke, data export). Falls back to SESSION_TIMEOUT_SECRET; if BOTH unset the step-up gate is a no-op — set in prod. `openssl rand -hex 32`. (Behavior: specs/auth-and-sessions.md.)

# Resend
RESEND_API_KEY=                     # Resend API key. Must be set on BOTH workers — the main worker sends transactional emails inline (welcome, billing, Plaid), the consumer worker sends from the email queue.
RESEND_FROM_EMAIL=                  # Optional override for the from-address. Defaults to "noreply@makeitcompound.com".
RESEND_WEBHOOK_SECRET=              # Svix signing secret (whsec_...) for /api/webhooks/resend. When set, the webhook becomes the source of truth for `email_send_counters` and the inline trackEmailSend() defers to it.

# Marketing
NEXT_PUBLIC_CALENDLY_URL=
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=

# Newsletter / marketing email — Resend (lib/marketing/audience.ts, /api/subscribe).
# Consolidated onto Resend 2026-06-23 (ConvertKit removed). Contacts + Topics
# in the same Resend account as transactional. All optional — sync is
# best-effort (no-op when unset). Set on the MAIN worker only.
RESEND_MARKETING_API_KEY=            # FULL-ACCESS Resend key (secret). The transactional RESEND_API_KEY is send-only (restricted) and 401s on contacts/topics endpoints, so audience ops use this dedicated key. Unset = newsletter capture no-ops.
RESEND_TOPIC_NEWSLETTER_ID=          # Resend Topic id ("Newsletter"). wrangler var. The public form opts subscribers into this; in-app toggle + unsubscribe flip it.
RESEND_TOPIC_PRODUCT_UPDATES_ID=     # Resend Topic id ("Product Updates"). wrangler var. Driven by the in-app product-updates toggle.
# Audience (consumer/coach) + signup_source are Resend CONTACT PROPERTIES (not
# env) — audience segments for broadcasts are built on the `audience` property
# in the Resend dashboard.

# Billing provider — Paddle is the SOLE provider (Stripe removed 2026-06-16)
BILLING_PROVIDER=                    # Optional. Unset = paddle. The only accepted value is "paddle"; getBillingProvider() THROWS on "stripe" (fails loud rather than mis-billing). The Paddle provider (lib/billing/providers/paddle.ts) is built but UNVERIFIED against a live account — sandbox-test before the prod cutover (Default Payment Link config + seat charge-before-grant; see docs/billing-provider-paddle-findings.md).
PADDLE_API_KEY=                      # Bearer token for the Paddle Billing REST API
PADDLE_ENV=                          # "sandbox" (default) | "production" — selects api base URL
PADDLE_WEBHOOK_SECRET=               # Notification-destination secret; verifies the Paddle-Signature HMAC on /api/webhooks/paddle (lib/billing/providers/paddle.ts)
PADDLE_CLIENT_TOKEN=                 # Public client-side token for Paddle.js (@paddle/paddle-js). Used by the /checkout overlay page (app/checkout) AND the Paddle Retain init (components/billing/PaddleScript) mounted on the marketing homepage + the authenticated /app portal layout. A LIVE token authenticates both Billing and Retain; Retain features only load on live accounts. ALSO seeds the legacy ProfitWell engagement snippet in app/layout.tsx: the snippet's pw-auth token is derived as `paddletoken_${PADDLE_CLIENT_TOKEN}` (verified against the live profitwell.js request) so the raw-HTML snippet that Paddle's Retain engagement-snippet checker greps for (id="profitwell-js" + public.profitwell.com/js/profitwell.js, loader-only per Paddle's SPA guide) is present — no separate PROFITWELL_TOKEN var needed. Set per-env in wrangler.jsonc (prod `live_…`, dev `test_…`).
PADDLE_MONTHLY_PRICE_ID=             # pri_… consumer Base monthly ($9.99/mo — 2026-06-24 repricing, was $12)
PADDLE_ANNUAL_PRICE_ID=              # pri_… consumer Base annual ($99/yr — 2026-06-24 repricing, was $120)
PADDLE_PLUS_MONTHLY_PRICE_ID=        # pri_… Compound PLUS (upper tier) monthly ($16.99/mo). Drives classifyPaddlePrice → plan_tier='plus' on the subscriptions row (migration 0107). Empty/unset = no Plus checkout + no webhook ever maps to 'plus' (tier safely stays 'base'). Tier is ORTHOGONAL to plan (billing cycle) and is NOT part of the app-access gate; it gates the Plus-only features (Ask AI; investment analysis + live Plaid holdings sync; tax-summary CSV export; automatic home valuation/AVM — monthly PDF reports are BASE, and manual investment/property entry stays free) via lib/billing/tier.ts → 402 `plus_required` (Phases 1–3 landed 2026-06-24). Set per-env in wrangler.jsonc + wrangler.consumer.jsonc.
PADDLE_PLUS_ANNUAL_PRICE_ID=         # pri_… Compound PLUS annual ($169/yr). Same notes as PADDLE_PLUS_MONTHLY_PRICE_ID.

# Compound for Coaches — B2B coach price IDs (2026-06-12 repricing; sponsored seats included)
PADDLE_COACH_STARTER_PRICE_ID=       # pri_… $79/mo — up to 10 clients, 10 sponsored seats included
PADDLE_COACH_GROWTH_PRICE_ID=        # pri_… $159/mo — up to 30 clients, 30 sponsored seats included
PADDLE_COACH_PRO_PRICE_ID=           # pri_… $299/mo — unlimited clients, 50 sponsored seats included
PADDLE_COACH_SEAT_PRICE_ID=          # pri_… sponsored-seat add-on, quantity-billed at $10/seat/mo beyond the included allotment (COACH_SEAT_OVERAGE_USD in lib/coach/plans.ts; floor $4 — COGS note there). Unset = overage sponsorship blocked.

# Market data (investment projections)
FMP_API_KEY=                         # Financial Modeling Prep key. Optional — used as fallback to Yahoo Finance via /stable/profile when Yahoo returns empty. Without it, Yahoo failures surface as "data unavailable" in the projection card. Free Basic tier (250 calls/day) is sufficient.

# Home value (AVM) — net-worth property valuation. Provider-abstracted
# (lib/home-value, mirrors getBillingProvider); RentCast is the first/only
# impl. Ships DARK behind HOME_VALUE_ENABLED. Detail: specs/home-value-integration.md.
HOME_VALUE_ENABLED=                  # Master gate ("true"/"1"/"yes" = on). Off by default; routes 404 + cron no-ops when off. Flip per-env like the PLAID_*_ENABLED switches. Automatic valuation is ALSO a Compound Plus feature (2026-06-24): every AVM cost path (estimate/link/refresh actions + REST + the monthly cron) checks `isPlusTier` — base users add a property with a MANUAL value for free, auto-track is Plus.
HOME_VALUE_PROVIDER=                 # AVM source. Default/unset = "rentcast". getHomeValueProvider() THROWS on any other value (fail loud, never value from an unintended source) — the abstraction point for ATTOM/Zillow later.
RENTCAST_API_KEY=                    # X-Api-Key for RentCast (self-serve; free tier of 50 calls/mo, paid plans above). Unset → estimate calls throw HomeValueError(auth) → routes return 503 provider_unavailable. Set on the MAIN worker (the monthly refresh runs there via the MAIN_APP service binding).
RENTCAST_API_BASE_URL=               # Optional override of the RentCast base URL (tests/mocks). Default https://api.rentcast.io/v1.
HOME_VALUE_COST_PER_LOOKUP=          # Est. USD per AVM call for the cost-alert tripwire (checkHomeValueCost). Default 0.20. Monthly spend ≈ auto-sync accounts × this.
HOME_VALUE_REFRESH_BATCH=            # Max property accounts re-estimated per monthly sweep. Default 500.
# Optional resilience tuning (default in code): HOME_VALUE_REQUEST_TIMEOUT_MS,
# HOME_VALUE_RETRY_MAX, HOME_VALUE_RETRY_BASE_DELAY_MS, HOME_VALUE_RETRY_MAX_DELAY_MS.

# Cloudflare platform
CLOUDFLARE_API_TOKEN=                # Token with "Browser Rendering: Edit". Drives all HTML→PDF rendering via the Browser Rendering REST API (lib/pdf/render.ts) — coach snapshot/compliance exports + transactions export on the MAIN worker, AND the monthly-report PDF in the cron on the CONSUMER worker. Set on BOTH workers. PDF generation is best-effort (fails closed to "no PDF"), but the monthly-report PDF + coach/transactions exports won't work without it. CLOUDFLARE_ACCOUNT_ID (already a var) is the other half.

# Native push
FCM_SERVICE_ACCOUNT_JSON=            # Service-account JSON (base64 or raw) for FCM HTTP v1. Main worker (notify() pushes) AND consumer worker (Gap-12 winback day-1/day-7 push complement — no-ops without it). Powers native push (Android + iOS via FCM→APNs proxy).

# Monitoring
SENTRY_DSN=
SENTRY_AUTH_TOKEN=
```

**Rules:**
- Env validated on startup via Zod (`schemas/env.ts`). Hard-required: the Supabase trio, `DATA_ENCRYPTION_KEY`, `RESEND_API_KEY` (plus `TURNSTILE_SECRET_KEY` when `ENVIRONMENT=production`) — the app will not start without them. **Conditionally hard-required in production:** when `ENVIRONMENT=production` AND signups are OPEN (`SIGNUPS_ENABLED=true`) AND the billing provider resolves to Paddle (the default), the superRefine also requires `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_MONTHLY_PRICE_ID`, and `PADDLE_ANNUAL_PRICE_ID` — these fail at deploy/boot rather than silently at the first checkout/webhook (mirrors the Turnstile fail-fast). The requirement is gated on signups being open so the **pre-launch** prod state (signups closed, Paddle/MoR not yet configured) still validates — and so you can't open prod signups without billing wired (the correct launch order). The dev worker (`ENVIRONMENT=development`) is unaffected. **Also hard-required in production (NOT gated on signups — protects existing admin/coach sessions even pre-launch):** `SESSION_TIMEOUT_SECRET`. Without it the idle/absolute session cap is skipped AND the step-up MFA gate on destructive actions (which falls back to this secret) becomes a no-op — both fail OPEN, so the superRefine fails the deploy/boot instead (security review 2026-06-25). Everything else in the schema is optional/feature-gated, and some secrets (`STEP_UP_SECRET`, `MAINTENANCE_BYPASS_TOKEN`, `FCM_SERVICE_ACCOUNT_JSON`, `CLOUDFLARE_API_TOKEN`, `FMP_API_KEY`) are read directly and NOT schema-validated — a typo there fails silently at the feature, not at boot. (`STEP_UP_SECRET` is optional because it falls back to the now-required `SESSION_TIMEOUT_SECRET`.)
- `SUPABASE_SERVICE_ROLE_KEY` and `DATA_ENCRYPTION_KEY` are server-side only — never prefixed with `NEXT_PUBLIC_`.
- Separate values for development and production (no staging env).
- Secrets the consumer worker needs (Resend, encryption, Plaid, `JOBS_TRIGGER_SECRET`, D1/KV/Queue bindings) must be set on the consumer worker too — see [specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md).
- `HEALTH_CHECK_SECRET` must also be configured as a GitHub Actions repository secret so the post-deploy smoke test can call `/api/health`. Same value in CF, GitHub Actions, and the uptime monitor.

---

## Development Guidelines

- Deploy via the procedure above (not auto-on-push). Use Tailwind for all styling.
  Use the Next.js App Router. Sanity Studio at `/studio` is dev-only.
- TypeScript strict mode — no `any`, no undocumented `@ts-ignore`. (Full coding
  guidelines now live in the specs: see [specs/security.md](specs/security.md) for
  API/validation/error rules and [specs/00-architecture.md](specs/00-architecture.md)
  for stack conventions.)
- Run `npm audit` before every production deployment — resolve all high/critical.
- Tests are **jest** (not vitest); `e2e/` is Playwright. Shared-package utils
  tests run in root jest (`npx jest packages/shared`); mobile verification is
  `cd mobile && npx tsc --noEmit && npx expo export --platform ios` (no mobile
  test suite yet — Session 2 adds one).
- **Documentation & specs must never lag the code.** A change ships with its doc
  and spec updates in the SAME change — a change that leaves any doc/spec
  describing old behavior is incomplete. On every change, sweep:
  - The matching **spec** under `specs/` — update the invariant/flow it touches.
  - This `CLAUDE.md` — if the change alters a contract, env var, deploy step, or
    known issue here.
  - Dedicated `docs/` files (health-check, ledger-sharding, ai-usage, …).
  - **Gotchas / investigations** — non-obvious footguns or root causes go next to
    the code or in the relevant spec; persistent cross-session ones go to a memory
    file.

---

## Pre-Deployment Checklist

- [ ] All secrets set on both workers via `wrangler secret put` (main + consumer)
- [ ] Plaid environment set to production (not sandbox)
- [ ] D1 migrations applied to all envs (`npm run migrate` + `npm run migrate:dev`)
- [ ] `npm audit` run — no high or critical vulnerabilities
- [ ] No `console.log` statements in production code
- [ ] No hardcoded secrets anywhere in codebase
- [ ] Workers tail logs reviewed for a clean window — no unexpected errors
- [ ] Health check endpoint returning 200 (with `x-health-token`)
- [ ] All `/app/*` routes verified as protected — unauthenticated access redirects
- [ ] Account deletion flow tested end to end — database verified clean after
- [ ] Plaid webhook signature validation confirmed working
- [ ] Anomaly detection alerts confirmed sending to admin email
- [ ] robots.txt configured — `/app/*` routes set to noindex
- [ ] Privacy Policy and Terms of Service live and linked from footer and login page
- [ ] All `[PLACEHOLDER]` markers resolved — `grep -rn "\[PLACEHOLDER" app/ components/ public/`
- [ ] Pricing constants in `app/(main)/_home/pricing-constants.ts` + `lib/coach/plans.ts` match the Paddle Dashboard products + price IDs
- [ ] **Mobile parity confirmed** — any new/changed web behavior is mirrored in the REST surface + `mobile/` (or explicitly deferred in `mobile/docs/session-handoff.md`)
- [x] Better Stack uptime monitors configured (health probe prod + dev; functional monitors homepage/login/pricing)
- [x] Better Stack status page live at https://status.makeitcompound.com

### Mobile pre-launch checklist

- [x] Sessions 2 + 3 of the mobile rebuild complete (all product + coach screens — see [mobile/docs/session-handoff.md](mobile/docs/session-handoff.md))
- [ ] App Store listing assets from [mobile/docs/app-store-metadata.md](mobile/docs/app-store-metadata.md) (copy + 10 screenshots)
- [ ] `mobile/.env` values set per env + `compound://auth/verify` added to the Supabase auth redirect allowlist
- [ ] Apply migration 0018 (`device_tokens`) to all D1 envs
- [x] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker (and on the consumer worker for the winback push complement) — set on all 4 targets (main + consumer, prod + dev) 2026-06-18, from Firebase project `make-it-compound`. Android client wired via `mobile/google-services.json` + `app.json` `android.googleServicesFile` (same project — required for token/sender to match; takes effect only in a fresh native build). iOS still needs the APNs auth key uploaded into the project's Cloud Messaging settings.
- [ ] Fill in iOS team ID + Android SHA-256 in `public/.well-known/*`
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV with real values (the in-app `UpdateGate` kill switch reads these; unset = fail-open, nobody is ever blocked)
- [ ] Set EAS project env vars (`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_SENTRY_DSN`) — `mobile/eas.json` carries only API URL + ENV per profile
- [ ] Verify Universal Links via Apple's CDN validator
- [ ] Send a test push to a real device to confirm the FCM path
- [x] Billing is store-safe / login-only (2026-06-24) — the app sells/manages NO subscription in-app and shows no purchase or portal CTA (the subscription-gate Paywall and settings/subscription screen are read-only, pointing users to makeitcompound.com as plain text). No native IAP and no billing API surface on mobile. At review time, confirm no screen links out to checkout/portal; to ever sell in-app, ship native IAP or take Apple's External-Link-Account entitlement / Google's external-offers program first

(Full mobile surface + native-client detail: [specs/mobile-and-api.md](specs/mobile-and-api.md).)

---

## Out of Scope (for now)

- On-site payment processing
- Custom course platform
- SMS-based MFA (TOTP only if MFA added)
- Native mobile app *client* build has FULL web parity (Sessions 1–5 done 2026-06-09/10); only deliberate web-only non-goals remain, listed with rationale in [mobile/docs/web-parity-gaps.md](mobile/docs/web-parity-gaps.md); store submission items in the Mobile pre-launch checklist above
