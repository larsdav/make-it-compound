# 05 · Web App (Next.js)

How the browser-facing app is structured and renders. The exhaustive UI surface
inventory (every page) is in [app-overview.md](../app-overview.md) §§5–9 — this doc is
the **structural** view: route groups, layouts, the render/data path, components, and the
REST-mirror seam.

---

## 1. Route groups (`app/`)

The App Router groups routes by zone. Parentheses make a group without affecting the URL.

```
app/
├── (main)/      Marketing — public. home (_home/), pricing, about, security, contact,
│                for-coaches, coaches/apply + coaches/demo, blog (Sanity), help,
│                resources/* (calculators), c/[slug] (coach public profiles),
│                legal set (terms/privacy/cookies/dpa/disclaimer/subprocessors),
│                newsletter, delete-account. Light-only theme.
├── (auth)/      login, signup, auth/* (mfa, accept-invite/[token], verify,
│                deletion-scheduled). Public — the front door.
├── (app)/       Consumer app /app/* + _actions/ (Server Actions). Dark mode enabled.
│                onboarding, dashboard, accounts, transactions, budget, bills,
│                subscriptions, goals, reports, analytics, forecast, taxes, interest,
│                retirement, ask, find-a-coach, coach-thread, settings/*, legal/reaccept,
│                reactivate.
├── (coach)/     Coach platform /coach/* — dashboard, clients/[id](/notes), insights,
│                outreach, invite, settings, onboarding.
├── (admin)/     /admin/* — users, coaches(/applications/[coachId]), clients/[id],
│                subscriptions, invites, audit, orphaned-items, recurring-streams.
└── api/         ~75 route folders — the mobile REST mirror + webhooks + jobs + public.
```

Each group has a `layout.tsx`:
- `(main)` — marketing header/footer (`components/layout/*`), always-dark footer.
- `(auth)` — minimal centered shell.
- `(app)` — the **portal shell**: `PortalSidebar` (context tabs: My Finances / Coaching /
  Admin), top chrome (`NotificationsBell`, `ThemeToggle`, `RefreshBalanceButton`,
  banners), `IdleWatcher`, `TimezoneSync`, the Paddle Retain script, realtime socket
  client. Pages use **PageShell + PageHeader** for consistent width/header.
- `(coach)` / `(admin)` — share the portal shell via the sidebar's context switch (a
  coach/admin never leaves the chrome to change zone).

Access to every group is enforced by `middleware.ts`, not the layout — see
[03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) §1.

---

## 2. The render & data path

```
Request ─► middleware (gate) ─► RSC page.tsx (server)
   page.tsx:  resolve user (getUser) → fetch via lib/<domain> (D1 + KV) →
              compute method framing (getMethodPageContext) → render server HTML →
              hand props to a client island <XClient/> (sibling *Client.tsx)
   Browser:   hydrate island → interactive → re-fetch/refresh via /api/* or actions
```

- **Reads** happen in the server component (`page.tsx`) — direct `lib/<domain>` calls,
  no HTTP round-trip. Loading states are the route's `loading.tsx` returning the named
  screen skeleton (`components/skeletons/screens/`).
- **Method framing:** budget-aware pages call `getMethodPageContext` /`framedMethod`
  (`lib/budget-methods/page-context.ts`) so budget, transactions, ask, reports,
  analytics, forecast, goals, bills, and settings render method-aware. Framing is
  best-effort (failure → generic page) and applies only to completed setups.
- **Writes** go through Server Actions (`actions.ts` / `_actions/`) → `lib/mutations/`
  (see [03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) §4).
- **Deploy skew is a real client failure mode.** A tab loaded before a deploy still
  holds the previous build's Server Action ids; posting one after the worker is
  replaced gets a 404 + `x-nextjs-action-not-found`, Next logs `Failed to find Server
  Action "<id>"`, and the client promise rejects with `UnrecognizedActionError`.
  Retrying can never work — only reloading can, so three layers cover the three places
  a rejected action lands (`lib/errors/stale-deployment.ts`):
  1. **call site `catch`** → `toastActionError(err, fallbackCopy)` swaps the generic
     "please try again" for a persistent reload prompt, and returns the copy it showed
     so inline error text stays in sync (`setError(toastActionError(e, msg))`). Use
     `isStaleDeploymentError(err)` where the surface has its own non-toast recovery.
  2. **error boundary** (an un-`catch`ed call in an async transition) → every portal
     `error.tsx` short-circuits skew to `components/errors/StaleDeploymentFallback`,
     because their "Try Again" `reset()` re-runs the same dead id.
  3. **unhandled rejection** → `components/portal/StaleDeploymentWatcher`, mounted in
     the `(app)`, `(coach)`, and `(admin)` layouts.

  Web-only — mobile calls `/api/*` and has no action ids.
- **Every client action call catches.** A Server Action can fail two ways: it *returns*
  `{ error }` (validation, business rules) or it *throws* (dropped connection, deploy
  skew, worker crash). Handling only the first leaves the second silently broken — the
  `if (res.error)` recovery never runs. Each `catch` therefore does three things:
  1. `logClientError(event, err, { module })` — a caught error is invisible to Sentry.
  2. **The same rollback its `!res.ok` branch does.** Optimistic row removed → put it
     back; `setBusy(true)` → clear it (otherwise the button spins forever); optimistic
     wipe → `router.refresh()` to re-sync from the server.
  3. `toastActionError(err, copy)` — never a raw `err.message` (tripwire:
     `__tests__/lib/errors/no-raw-error-copy.test.ts`).

  Copy states what did **not** happen ("nothing was moved", "your draft is still here"),
  because after a failed write the user's next question is whether it half-landed.
  Deliberately fire-and-forget calls (`void action()`) carry an explicit
  `.catch(logClientError)` so they log instead of floating as unhandled rejections.

---

## 3. `/api/*` — the mirror, webhooks, jobs

`app/api/` has ~75 folders. Three categories:

| Category | Examples | Auth |
|---|---|---|
| **Mobile REST mirror** | `transactions`, `budget`, `categories`, `goals`, `debts`, `accounts`, `envelope`, `zero-based`, `fifty-thirty-twenty`, `pay-yourself-first`, `custom`, `bills`, `forecast`, `tax-summary`, `wealth-building`, `ask`, `coach`, `household`, `settings`, `notifications`, `devices`, `push` | `getApiUser()` (Bearer or cookie) |
| **Webhooks** | `webhooks/paddle`, `webhooks/plaid` (via `plaid/*`), `webhooks/resend` | provider signature verification (bespoke, not `apiError`) |
| **Jobs** (called by the consumer cron over `MAIN_APP`) | `jobs/reconcile`, `jobs/hard-delete`, `jobs/process-exports`, `jobs/reap-entitlements`, `jobs/reconcile-seats`, `jobs/home-value-refresh` | `Authorization: Bearer <JOBS_TRIGGER_SECRET>` |
| **Public / misc** | `health`, `csp-report`, `subscribe`, `share`, `vitals`, `r2`, `public/*` | varies |

The mirror routes call the **same** `lib/mutations/` helpers the Server Actions use, so
web and mobile can never diverge in behavior. New `/api/*` routes return the
`{ error, code?, issues? }` shape via `apiError()`.

> **Mirror parity is a hard rule:** every consumer Server Action has a parallel `/api/*`
> route. Map + rationale: [specs/mobile-and-api.md](../../specs/mobile-and-api.md).

---

## 4. Components & schemas

- `components/app/*` — consumer dashboard cards/widgets (FreedomHeroCard,
  WealthBuildingCard, BudgetHealthScore, CashflowSankey, CoachHubCard, …).
- `components/portal/*` — sidebar, nav, bell, banners, IdleWatcher, TimezoneSync.
- `components/coach/*`, `components/dashboard/[method]/*` (method-specific dashboards),
  `components/errors/*` (method-system error UI), `components/skeletons/*` (loaders),
  `components/ui/*` (primitives), `components/billing/*` (Paddle scripts).
- **Shared chrome primitives (2026-07-10 UI-consistency pass — reach for these
  instead of hand-rolling):** `components/ui/SegmentedControl.tsx` (pill
  toggle), `components/ui/DismissibleAlertCard.tsx` (localStorage-dismissible
  list card, generalizes the old `BudgetAlertsCard`/`SpendingAnomaliesCard`
  pattern), `components/ui/ConfirmDialog.tsx` (built on `Dialog`, incl. a
  type-to-confirm phrase gate), `components/ui/StatGrid.tsx` (responsive
  2/3/4-col stat-tile grid), `components/app/SettingsSubpageHeader.tsx`
  (back-link + eyebrow + title — used by every real `/app/settings/*`
  subpage), `components/app/CoachHubCard.tsx` (merges the dashboard's
  `CoachGoalProposalCard`/`CoachActionItemsCard`/`HomeworkCard` into one "From
  your coach" card, auto-hidden when all three are empty),
  `components/dashboard/MethodDashboardCard.tsx` + `MethodBadge` (shared outer
  card + method-name eyebrow used by all 5 method dashboards — each dashboard
  still owns its own internals), `components/ui/CollapsibleSection.tsx`
  (moved from `components/coach/` 2026-07-10 so the rest of `/app` — interest,
  budget, admin — shares one `<details>`/`<summary>` chevron treatment instead
  of each page hand-rolling its own; `components/coach/CollapsibleSection.tsx`
  is now a one-line re-export so existing coach imports keep working),
  `components/coach/CoachChecklist.tsx` (decides which first-run coach
  checklist renders on `/coach` — never both), `components/coach/CopyCodeButton.tsx`.
  `Card` gained a `surface` prop (default on; set `false` when the caller
  supplies its own background); `Badge` gained `emerald`/`rose`/`amber`/
  `neutral` (+ `-outline`) variants and `sm`/`xs` sizes; the progress-bar
  component gained `segments` (stacked multi-series fill) and
  `orientation="vertical"`.
- **Dashboard below-fold** (`app/(app)/app/DashboardBelowFold.tsx`) groups
  into three labeled sections, each rendered only when it has content: "From
  your coach" (`CoachHubCard`), "This month" (wealth-building, up to the 2
  highest-severity attention banners, top spending/goals, upcoming bills),
  "Trends" (net-worth history + cash-flow charts).
- **Budget page** (`app/(app)/app/budget/page.tsx`) collapses the pay-period
  overlay, editable income card, and Ready-to-Assign into one collapsible
  "Plan" panel (open by default); a second collapsible holds the classic
  category-budget/sinking-fund tools when a mapping-method has no classic
  budget rows for the month. Underlying math/behavior is unchanged — only the
  render location moved.
- **Transactions page** consolidates its banners (smart-search matches,
  uncategorized nudge, suggested transfers, bulk-category suggestion,
  low-AI-confidence hint) into one `AttentionStack` slot: only the
  highest-priority non-empty banner shows, with a "+N more suggestions" toggle
  for the rest.
- **Analytics page** groups its cards into 4 labeled sections: Overview, Cash
  Flow, Trends, Merchants.
- The client-side jsPDF monthly-report generator was deleted 2026-07-10
  (`jspdf`/`jspdf-autotable` removed from `package.json`); analytics'
  `MonthlyReportButton` is now a plain link to `/app/reports`, whose
  cron-generated, server-rendered PDF is the single monthly-report source. The
  separate transactions CSV/PDF export (`/api/transactions/export-pdf`) was
  already server-rendered and is unaffected.
- `schemas/` — `schemas/domain/*` (Zod models, e.g. `subscription.ts` holds `gateForApp`),
  `schemas/api/*` (the web↔mobile wire contract, `responses.ts`), `schemas/env.ts`
  (boot-time validation — the app won't start if a required secret is missing).
- Brand tokens: `lib/brand.ts` (mirror of `packages/shared/brand.ts`), `app/globals.css`
  `@theme` block (Tailwind v4). Never hardcode a hex in a component.

---

## 5. Build/runtime specifics

- Built with `opennextjs-cloudflare build` → `.open-next/` (the worker + assets); the
  incremental cache is R2-backed (`NEXT_INC_CACHE_R2_BUCKET`).
- `next.config.ts` / `open-next.config.ts` hold caching, image, and runtime config.
- The per-request CSP **nonce** in middleware forces dynamic rendering on every route
  it is applied to (no static/ISR/PPR while the nonce is in the request header — see
  `csp-nonce-forces-dynamic`). Since 2026-07-07 the static marketing zone
  (`isMarketingCspPath`, [lib/csp.ts](../../lib/csp.ts) — moved there from
  middleware.ts 2026-07-09 so it's unit-testable) is EXEMPT: those routes get a
  nonce-free marketing CSP (`buildMarketingCsp`) so they can be
  prerendered/ISR'd — the `revalidate` exports on marketing pages are live again.
  Portal/auth/UGC routes (`/app`, `/coach`, `/admin`, `/auth`, `/c/[slug]`,
  `/r/[code]`, `/signup`, `/checkout`, `/share`) keep the nonce and stay
  per-request dynamic; anything prerenderable (incl. the `/coaches` ISR
  directory and `/thank-you`) MUST be on the marketing tier or its cached
  body's scripts get blocked by a nonce'd CSP — this shipped broken on
  `/coaches/toolkit` + `/tools/*` (2026-07-09), both added after the split
  without a list entry. The guard test
  `__tests__/lib/csp-marketing-zone.test.ts` now walks `app/(main)` and fails
  when a page is neither marketing-classified nor a frozen nonce-tier
  exception. Contract: [specs/security.md](../../specs/security.md)
  §Security headers.
- The profiler shows the worker is **CPU-bound, not D1-bound** — slow RSC = render CPU +
  cold start, not query latency (`perf-worker-cpu-bound`).
- Known dev gotcha: Next 16 `isAbsoluteUrl is not a function` in the browser bundle can
  break dev `onSubmit` handlers; test auth via `npm run preview` (production build). Full
  note in [CLAUDE.md](../../CLAUDE.md) "Known issues".

Next: [06-mobile-app.md](06-mobile-app.md).
