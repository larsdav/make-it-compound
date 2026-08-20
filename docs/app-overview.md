# Make It Compound — Whole-App Overview (new-developer guide)

This is the front door. Read it first, then go deep in the relevant
[`specs/`](../specs/) file. **Precedence on any conflict:** running code (verify
it) → `specs/` → [CLAUDE.md](../CLAUDE.md) → `docs/` (this file) → comments. The
specs are the behavioral source of truth; this doc orients you across all of them
and inventories every UI surface. Where a flow has an exact contract (error codes,
invariants, edge cases), this doc points you at the spec rather than restating it
(so it can't drift).

## At a glance

```
                          makeitcompound.com  (one Next.js app, OpenNext → Cloudflare Workers)
                                        │
        ┌───────────────┬───────────────┼───────────────┬────────────────┐
        ▼               ▼               ▼               ▼                ▼
   (main)          (auth)          (app)            (coach)          (admin)
   Marketing       Login/MFA/      Customer app     Coach platform   Platform admin
   PUBLIC          invite          /app/*           /coach/*         /admin/*
   coach-first     PUBLIC          consumer OR      role coach/admin role admin +
   pitch                           coach sub        + approved +     ADMIN_EMAIL
                                                     coach sub
        └───────────────┴───────────────┬───────────────┴────────────────┘
                                         │  middleware.ts = session + zone gating (KV profile cache, 300s)
                                         ▼
   ┌─────────────────────────────── MAIN WORKER (wrangler.jsonc) ───────────────────────────────┐
   │  RSC pages · Server Actions · /api/* (mobile mirrors) → lib/<domain> → D1 (filter by user_id)│
   └───────────────┬───────────────────────────────────────────────────────────┬────────────────┘
                   │ enqueue (PLAID_QUEUE · email · fanout)                      │ service binding
                   ▼                                                             ▼
   ┌──────────── CONSUMER WORKER (wrangler.consumer.jsonc) ────────────┐   ┌──── external ────┐
   │  queues · crons (daily 02:00 UTC…) · Durable Objects ·            │   │ Supabase (auth)  │
   │  Workflows (Plaid onboarding, account deletion)                   │   │ Plaid · Paddle   │
   │  → lib/plaid/sync, notifications, retention, AI narratives        │   │ Resend · Sanity  │
   └───────────────────────────────────┬──────────────────────────────┘   └──────────────────┘
                                        ▼
        D1 ×6:  core (profiles/accounts/categories/subs) · ledger (transactions, shardable) ·
                audit (hash-chained log) · sessions (coach↔client)        — NO RLS, NO cross-DB cascade
```

---

## 1. What the product is

**Make It Compound** is the *company* / coaching business / content brand.
**Compound** is the *budgeting app* product. The two names coexist intentionally
and must never be merged in copy ("Make It Compound App", "The Compound App",
"MIC Compound" are all forbidden — see
[marketing-content-legal.md](../specs/marketing-content-legal.md)).

It is **one Next.js (App Router) codebase serving one product with two purchase
paths**, deployed to Cloudflare Workers via OpenNext:

| | |
|---|---|
| **Primary buyer** | **Coaches / advisors** — $79 / $159 / $299 per month (`coach_subscriptions`). Their plan *includes* their own Compound consumer app + 10/30/50 sponsored client seats (overage $10/seat/mo). |
| **Secondary buyer** | **Individuals** — Base $9.99/mo or $99/yr; Plus $16.99/mo or $169/yr (`subscriptions`). Can connect a coach anytime. |
| **Audience** | Middle-income families. |
| **Voice** | Motivational, energetic, approachable — not corporate. |

Two billing surfaces, **one product**: consumer billing and coach billing are
separate tables / Paddle prices / gating, but share auth, Plaid, DB, and email.

---

## 2. The four zones & access gating

Everything is served from `makeitcompound.com`. Routes are grouped in `app/` by
zone, and [`middleware.ts`](../middleware.ts) enforces access on every request.

| Zone | Route group | Path | Who gets in |
|---|---|---|---|
| **Marketing** | `(main)` | `/` and siblings | Public |
| **Auth** | `(auth)` | `/login`, `/signup`, `/auth/*` | Public (the front door to the app) |
| **Customer app** | `(app)` | `/app/*` | Active/trialing consumer sub **OR** active coach sub (coach plans bundle the app) |
| **Coach platform** | `(coach)` | `/coach/*` | role coach/admin **AND** approved `coach_profiles` **AND** (most routes) active `coach_subscriptions` |
| **Platform admin** | `(admin)` | `/admin/*` | role admin **AND** email == `ADMIN_EMAIL` (role alone is never enough) |

**How gating works under the hood:** `middleware.ts` reads the verified user from
the Supabase session cookie, then loads a **KV-cached profile row**
(`profile:<userId>`, 300s TTL, [lib/subscription.ts](../lib/subscription.ts)) to
check `role`, subscription state, onboarding/deletion flags. Any code path that
writes a cached profile column **must** call `invalidateProfileCache` — see the
contract list in [CLAUDE.md](../CLAUDE.md). Deep dive:
[auth-and-sessions.md](../specs/auth-and-sessions.md),
[security.md](../specs/security.md).

> **Identity rule (memorize this):** the user id ALWAYS comes from
> `await getUser()` (cookie) or the verified bearer-JWT path — **never** from a
> request body or URL param. D1 has no row-level security, so **every query
> filters by `user_id` explicitly**.

---

## 3. Architecture & tech stack

| Layer | Tool |
|---|---|
| Hosting | Cloudflare Workers via OpenNext (legacy "Pages" wording = Workers) |
| Frontend | Next.js App Router + Tailwind |
| Language | TypeScript strict (no `any`, no unexplained `@ts-ignore`) |
| Auth | Supabase magic link (ES256 JWTs — verify via JWKS, not HS256) |
| App data | Cloudflare **D1** (six databases; no RLS) |
| Financial data | **Plaid** (transactions product only) |
| Payments | **Paddle** |
| Email | **Resend** |
| CMS / blog | **Sanity** (Studio at `/studio`, dev-only) |
| AI | Cloudflare Workers AI via AI Gateway + Vectorize |
| Errors | Sentry (server + consumer + browser all live) |
| Booking/video | Calendly / YouTube (external embeds) |

### Two deployed workers

1. **Main worker** (`wrangler.jsonc`) — the Next.js app. Serves all requests,
   runs Server Actions + `/api/*` routes.
2. **Consumer worker** (`wrangler.consumer.jsonc`) — queues, crons, Durable
   Objects, Workflows. All async/background work runs here so user requests never
   block.

**Secrets/bindings that both need must be set on BOTH** (Resend, encryption,
Plaid, `JOBS_TRIGGER_SECRET`, FCM, D1/KV/Queue bindings). `lib/plaid/sync.ts`
runs in the consumer. Deep dive:
[background-jobs-and-workers.md](../specs/background-jobs-and-workers.md), and
[workflows.md](workflows.md) for the two durable Workflows.

### The six D1 databases

`compound-core`, `compound-ledger`, `compound-audit`, `compound-sessions`,
`compound-cache`, `compound-notifs` (bindings `DB_CORE`/`DB_LEDGER`/`DB_AUDIT`/
`DB_SESSIONS`/`DB_CACHE`/`DB_NOTIFS`; ledger is additionally shardable). Rough
split: **core** = profiles/accounts/categories/subscriptions/budget-method tables;
**ledger** = transactions + monthly summaries + transfer pairs + holdings
(shardable); **audit** = hash-chained `audit_log` + webhook/cost/email ledgers;
**sessions** = coach↔client interaction tables (notes, messages, invites, action
items, proposals); **cache** = rebuildable merchant + fund intelligence;
**notifs** = the notification feed. There is **no cross-DB cascade** — deletes
outside core must be explicit. Migration discipline + the `-- Apply to:
compound-<db>` routing comment are in
[database-and-migrations.md](../specs/database-and-migrations.md), the full table
inventory is in [docs/architecture/04-data-model.md](architecture/04-data-model.md),
and the deploy procedure is in [CLAUDE.md](../CLAUDE.md).

### Request lifecycle (mental model)

```
browser → middleware.ts (session + zone gating, KV profile cache)
        → Next route (RSC page  OR  /api route  OR  Server Action)
        → lib/<domain> logic → D1 (filtered by user_id) / KV cache
        → mutations also enqueue async work → PLAID_QUEUE / email queue / DO
consumer worker drains queues + runs crons/workflows out of band
```

---

## 4. Repo layout (where things live)

- `app/` — routes, grouped by zone (`(main)`, `(auth)`, `(app)`, `(coach)`,
  `(admin)`). A page is `page.tsx`; its client island is usually a sibling
  `*Client.tsx`; Server Actions live in `actions.ts` next to the page.
- `lib/` — domain logic, one folder per domain (`auth`, `coach`, `plaid`,
  `budget`, `ai`, `notifications`, `mutations`, …). **`lib/mutations/`** holds the
  SQL shared by Server Actions **and** their REST mirrors (see §13).
- `schemas/` — Zod. `schemas/domain/*` models, `schemas/api/*` shared
  request/response shapes (the web↔mobile contract), `schemas/env.ts` startup
  validation (app won't boot if a required secret is missing).
- `src/db/schema/{core,ledger,audit,sessions}.sql` — base schema;
  `src/db/migrations/NNNN_*.sql` — numbered incremental migrations.
- `src/workers/` — consumer entry (`queue-consumer.ts`), `cron/`, Durable Objects,
  `workflows/`.
- `components/` — `components/app/*` (consumer cards/widgets),
  `components/portal/*` (sidebar, nav, bell, banners), `components/coach/*`,
  `components/layout/*` (marketing header/footer).
- `mobile/` — Expo / React Native client (own package, excluded from web
  tsconfig + jest; rebuilt greenfield 2026-06-09 at this location).
- `docs/` — operational refs (this file). `specs/` — behavioral contracts.
- `middleware.ts`, `wrangler*.jsonc`, `next.config.ts`, `open-next.config.ts`.

---

## 5. Auth & onboarding flows

Spec: [auth-and-sessions.md](../specs/auth-and-sessions.md). Captcha:
[CAPTCHA memory] — web enforces **Turnstile** app-side; verification **fails
closed** if `TURNSTILE_SECRET_KEY` is missing/misnamed (even on deployed dev).

| Page | Path | What it does |
|---|---|---|
| **Login** | `/login` | Email → magic link. Turnstile challenge. Submitting emails a one-time link; clicking it establishes the Supabase session cookie and redirects into `/app`. |
| **Signup** | `/signup` | Same magic-link flow for new individuals; records legal acceptance (Terms/Privacy version + content hash — [legal acceptance memory]). |
| **MFA** | `/auth/mfa`, `/auth/mfa/enroll`, `/auth/mfa/recovery` | TOTP enrollment + challenge + recovery codes. MFA gates **step-up** for destructive actions (account delete, MFA/recovery changes, session revoke, data export) via the `mic-mfa-step` cookie (`STEP_UP_SECRET`). |
| **Accept invite** | `/auth/accept-invite/[token]` | A coach-invited client lands here, signs in via magic link, and is auto-connected to the inviting coach. Turnstile-gated (gap closed 2026-06-04). |
| **Onboarding** | `/app/onboarding` | First-run after first login: 3-step wizard (Welcome+terms, Profile, Accounts) that hands off straight into budget-method setup (`/app/onboarding/method` → the chosen method's flow) as one continuous flow under a shared 5-phase progress strip. `onboarding_completed_at` (cached profile column) flips when the Accounts step finishes; middleware routes here until then. |
| **Deletion scheduled** | `/auth/deletion-scheduled` | Shown when a user with a pending soft-delete signs in; offers cancel within the 7-day grace window. |

**Session enforcement:** idle/absolute timeout via the `mic-activity` cookie
(`SESSION_TIMEOUT_SECRET`; if unset the check is **bypassed** — must be set in
prod). `IdleWatcher` + `TimezoneSync` (components/portal) run client-side.

---

## 6. The Consumer App (`/app/*`)

The whole app shares one **`PortalSidebar`** ([components/portal/PortalSidebar.tsx](../components/portal/PortalSidebar.tsx))
with context tabs — **My Finances** (always), **Coaching** (coach/admin), **Admin**
(admin) — so a coach/admin switches context without leaving. Top chrome:
**NotificationsBell** (realtime unread count + dropdown), **ThemeToggle**,
**RefreshBalanceButton**, and banners (`ReauthBanner` when a Plaid item needs
re-login, `AnnualUpsellBanner`, etc.). Pages use **PageShell + PageHeader** for
consistent width/header ([portal layout memory]).

Sidebar sections & destinations (from the nav source):

> **Money:** Dashboard, Accounts, Transactions, Budget, Bills ·
> **Planning:** Goals & Debts, Reports, Progress, Analytics, Forecast,
> Retirement (Plus), Subscriptions, Ask Compound (Plus) ·
> **Taxes:** Tax Summary, Interest paid ·
> **Account:** Find a coach, Coach Messages, Settings, Help

### 6.1 Dashboard — `/app` ([page.tsx](../app/(app)/app/page.tsx))

The home hub. If no bank is connected it shows an empty state with a **Connect an
account** CTA → `/app/accounts`. Once data exists it renders a stack of cards
(all in `components/app/`):

- **FreedomHeroCard** — the headline "financial freedom / safe-to-spend" figure.
- **WealthBuildingCard** — "money moved toward your future": saving + investing
  `flow_role` transfers (KV-cached) **plus** declared 401(k)/match/HSA prorated
  onto the same month-to-date window, since pre-tax money never lands in a bank
  account and so can't appear in the transfer rollup. Employer match is its own
  row. See contract in CLAUDE.md.
- **RealSavingsRateCard** — savings rate (keys off `kind='transfer'` exclusion).
- **BudgetHealthScore** + **BudgetAlertsCard** — weekly score + threshold alerts;
  alerts link to `/app/budget`.
- **CashflowSankey** + 6-month trend (KV-cached dashboard aggregates).
- **SpendingInsightCard** / **SpendingAnomaliesCard** — AI/heuristic surfacing.
- **RoundupCard**, **NetWorthMilestoneBanner**, **WinOfWeekBanner** — engagement.
- **GettingStartedChecklist** — onboarding nudges until complete.
- For coached users: **CoachHubCard** (2026-07-10 — merges `CoachGoalProposalCard`,
  `CoachActionItemsCard`, and `HomeworkCard` into one "From your coach" card;
  auto-hidden when all three are empty).
- **DashboardBelowFold** (`app/(app)/app/DashboardBelowFold.tsx`) — everything
  below the hero, grouped into three labeled sections rendered only when they
  have content: **"From your coach"** (`CoachHubCard`), **"This month"**
  (wealth-building, up to the 2 highest-severity attention banners, top
  spending/goals, upcoming bills), **"Trends"** (net-worth history + cash-flow
  charts); recent transactions render last, unlabeled.

> The dashboard's 6-month cash-flow trend + prior-3-month category spend are
> KV-cached and **busted by `invalidateRecurringCaches`** on every transaction
> write (CLAUDE.md contract). If the dashboard looks stale after an edit, that's
> the hook to check.

### 6.2 Accounts — `/app/accounts`

Connected banks + balances. **Connect an account** launches **Plaid Link**; on
success the link triggers the **PlaidOnboardingWorkflow** (durable initial sync —
see [workflows.md](workflows.md)). Per-item: re-authenticate (when Plaid flags
`ITEM_LOGIN_REQUIRED` — surfaced by `ReauthBanner`), refresh balances
(`RefreshBalanceButton`, costs a Plaid call), and remove an item. Balances are
cached; item health + cost model in [plaid-integration.md](../specs/plaid-integration.md).
Manual accounts cover non-Plaid assets, including **property/vehicle subtypes**
(migration 0082) — illiquid assets that count toward net worth via
`isAssetAccount` ([schemas/domain/account.ts](../schemas/domain/account.ts)) but
are deliberately excluded from liquid/FI math (`lib/freedom-inputs.ts`).

### 6.3 Transactions — `/app/transactions` ([TransactionList.tsx](../app/(app)/app/transactions/TransactionList.tsx))

The ledger. List with filters/search; per-row you can **recategorize**, **split**
(splits stored in core, parent nulled in ledger — [splits memory]), add notes, and
mark/confirm transfers. Its "attention" banners (smart-search matches,
uncategorized nudge, suggested transfers, bulk-category suggestion, low-AI-
confidence hint) consolidate into a single `AttentionStack` slot (2026-07-10)
showing only the highest-priority non-empty one, with a "+N more" toggle for
the rest. **Import CSV / OFX** (`CsvImport.tsx`) brings in history
from any bank export — CSV with column mapping, QFX/OFX parsed automatically
(`lib/import/ofx.ts`). Categorization rules + the `kind`/`flow_role` axes are the
heart of every aggregate — read
[transactions-and-categorization.md](../specs/transactions-and-categorization.md)
before touching anything here, and note the **`kind='transfer'` vs `flow_role`**
contract in CLAUDE.md (getting it wrong double-counts savings as spending).

### 6.4 Budget — `/app/budget` ([page.tsx](../app/(app)/app/budget/page.tsx))

Envelope budgeting against **expected income** (recurring + planned) for the live
month, not just landed transactions ([budget expected-income memory]). Per
category: set target, see spent vs envelope (`amount_cents + rollover_cents`, with
transfer-exclusion + refund-netting), **cover** an overspend by moving budget
between categories (stable error codes `same_category|missing_from|missing_to|
insufficient` — never rename, mobile depends on them). **ReadyToAssign** shows
unassigned income. Since 2026-07-10 the pay-period overlay, income card, and
ReadyToAssign live inside one collapsible **"Plan"** panel (open by default,
math/behavior unchanged — only the render location moved); a second
collapsible holds the classic category-budget/sinking-fund tools when a
mapping-method has no classic rows for the month. The proactive
**budget-threshold alerts** (push) MUST mirror this page's math — see the
CLAUDE.md contract. Spec:
[budgets-goals-debts.md](../specs/budgets-goals-debts.md).

### 6.5 Bills — `/app/bills` & Subscriptions — `/app/subscriptions`

Two views of recurring detection. **Bills** = recurring outflows (rent, utilities)
with due dates/cadence; **Subscriptions** = recurring services, often the target
of "cancel this" insights. Both read Plaid-detected `recurring_streams` (pulled by
the onboarding workflow's `sync-recurring-streams` step + the
`RECURRING_TRANSACTIONS` webhook). They cross-link each other.

### 6.6 Goals & Debts — `/app/goals`

Savings goals + debt payoff. Create/edit goals with targets and contributions;
debts with balances/rates and payoff strategy. Net-worth + milestones feed the
dashboard banner. Spec: [budgets-goals-debts.md](../specs/budgets-goals-debts.md).

### 6.7 Planning & analysis

| Page | Path | What it shows |
|---|---|---|
| **Reports** | `/app/reports` | Monthly report (the consumer-worker cron assembles it + a branded PDF; includes forward-looking "safe to spend this month"). **ShareReportButton** creates a public `/share/[shareId]` snapshot. |
| **Analytics** | `/app/analytics` | Spending charts / category breakdowns ([SpendingCharts.tsx](../app/(app)/app/analytics/SpendingCharts.tsx)), grouped into 4 labeled sections: Overview, Cash Flow, Trends, Merchants. Its monthly-report button now just links to `/app/reports` — the client-side jsPDF generator was deleted 2026-07-10. |
| **Forecast** | `/app/forecast` | Cash-flow projection forward; CTAs into Budget/Subscriptions/Accounts to improve it. |
| **Tax Summary** | `/app/taxes` | Tax-relevant category rollups. |
| **Interest paid** | `/app/interest` | Interest paid across debts; links to taxes/goals. |
| **Retirement** | `/app/retirement` | Holdings per investment account (Plaid-synced or manual) + projection from each fund's 10y CAGR/volatility (fund-metrics drain, FMP). Re-enabled 2026-06-10. |
| **Ask Compound** | `/app/ask` | AI Q&A over your own data (`POST /api/ask` — Workers-AI classify→answer, [specs/ai-features.md](../specs/ai-features.md)). Stateless, plain-text answers, observe-not-advise. |

### 6.8 Coach connection (consumer side)

| Page | Path | What it does |
|---|---|---|
| **Find a coach** | `/app/find-a-coach` | Browse the public coach directory (KV-cached, [directory-cache](../lib/coach/directory-cache.ts)); connect via a coach's connection code. `FindACoachNudge` surfaces this elsewhere. |
| **Coach Messages** | `/app/coach-thread` | The client↔coach message thread (lives in `compound-sessions`). If unconnected, prompts to find a coach. |

The canonical connection code is **`profiles.coach_connection_code`**
(`coach_profiles.connection_code` is dead — [coach connection code memory]).

### 6.9 Settings — `/app/settings/*`

| Sub-page | Path | Contents |
|---|---|---|
| Account | `/app/settings/account` | Profile (name, avatar via `AvatarUpload`, timezone). Writes cached profile columns → must bust the profile cache. |
| Security | `/app/settings/security` | MFA enroll/disable, recovery codes, active sessions + revoke (step-up gated). |
| Billing | `/app/settings/billing` | Consumer Paddle sub — upgrade/downgrade/cancel, portal link. |
| Household | `/app/settings/household` | Household bundle invites (one sub covers the household). `household-coverage-ended` page handles loss of coverage. |
| Categories | `/app/settings/categories` | Manage categories; any change must call `invalidateCategoriesForUser`. |
| Rules | `/app/settings/rules` | Auto-categorization rules. **Defaults re-seed every login**, not first-login — deleting a default re-appears unless tombstoned ([default rules re-seed memory], migration 0075). |
| Notifications | `/app/settings/notifications` | In-app/email/push prefs incl. `inapp_budget_alerts_enabled`, `budget_alert_threshold_pct`. |
| Data | `/app/settings/data` | Export (step-up gated) + **Delete account** (schedules the 7-day soft delete → `AccountDeletionWorkflow`). |
| Coach (own) | `/app/settings/coach` | A consumer who is also a coach manages the coach connection here. |

Legal re-acceptance is forced at `/app/legal/reaccept` on a version bump
([legal acceptance memory]).

---

## 7. The Coach Platform (`/coach/*`)

Spec: [coach-platform.md](../specs/coach-platform.md). Coach tables live in
**`compound-sessions`**, not core ([coach tables memory]).

| Page | Path | What it does |
|---|---|---|
| **Coach onboarding** | `/coach/onboarding` | Post-approval setup; `CoachSetupChecklist` walks profile + first invite. |
| **Dashboard** | `/coach` | Client roster (`ClientsTable`), filters (`?filter=inactive|needs_attention`), `ActionItemsPanel`. Gated on plan + finished profile; prompts **Upgrade plan** / **Finish profile** when not. |
| **Client detail** | `/coach/clients/[id]` | A single client's finances (read), action items, goal proposals. |
| **Client notes** | `/coach/clients/[id]/notes` | Private session notes. |
| **Insights** | `/coach/insights` | Cross-client signals (inactive, needs attention) with deep links into the filtered roster. |
| **Outreach** | `/coach/outreach` | Client outreach / messaging at scale. |
| **Invite Clients** | `/coach/invite` | Generate invite links / connection code (consumes a client seat against the plan limit: Starter 10 / Growth 30 / Pro unlimited). |
| **Coach Settings** | `/coach/settings` (`?tab=billing`) | Profile + **directory photo** (separate from personal avatar — [coach avatar memory]), `is_accepting_clients` toggle (busts the directory cache), and coach Paddle billing. |

Coaches reach all of this via the **Coaching** context tab in the shared sidebar.
Approval to become a coach starts at marketing `/coaches/apply` → admin review.

---

## 8. The Admin zone (`/admin/*`)

Single platform admin (`ADMIN_EMAIL` **and** role admin). Read-mostly operational
tooling.

Page order below matches the sidebar's Admin group (`components/portal/PortalSidebar.tsx`):

| Page | Path | Purpose |
|---|---|---|
| **Dashboard** | `/admin` | Platform health/metrics. |
| **Engagement** | `/admin/engagement` | DAU/WAU/MAU, 30-day daily-active series (web/mobile split), 8-week signup-cohort retention — [specs/engagement-and-progress.md](../specs/engagement-and-progress.md). |
| **My Clients** | `/admin/clients`, `/admin/clients/[id]` | Admin-as-coach client views. |
| **Coaches** | `/admin/coaches`, `/admin/coaches/[coachId]` | Manage approved coaches. |
| **Coach Applications** | `/admin/coaches/applications` | Approve/reject pending coach applications. |
| **All Users** | `/admin/users` | User lookup. (To view a user's data, connect as their coach, then use `/coach`.) |
| **Subscriptions** | `/admin/subscriptions` | Billing oversight (both surfaces). |
| **Recurring Streams** | `/admin/recurring-streams` | Inspect detected streams. |
| **Testimonials** | `/admin/testimonials` | Approve/reject submitted member testimonials before they render on the homepage. |
| **Audit Log** | `/admin/audit` | The hash-chained `audit_log` — **append-only, never edit/delete interior rows** (CLAUDE.md SEV-1 contract). |
| **Orphaned Items** | `/admin/orphaned-items` | Plaid items the sync dead-lettered ([orphaned item memory]). |
| **Legacy Invites** | `/admin/invites` | Outstanding invites (sidebar label renamed 2026-07-10; route unchanged). |

---

## 9. The Marketing site (`/`)

Spec: [marketing-content-legal.md](../specs/marketing-content-legal.md).
**Coach-first** ordering (as of 2026-05-25); the primary CTA everywhere is
**Apply as a Coach** (`/coaches/apply`), with **See the demo** (`/coaches/demo`)
secondary. Pages: home `/`, `/for-coaches`, `/pricing`, `/about`, `/security`,
`/contact`, `/coaches/apply`, `/coaches/demo`, blog (`/blog`, Sanity-backed),
`/help` (+ articles), resources/calculators (`/resources/*` — rent-vs-buy,
debt-payoff, loan), coach public profiles `/c/[slug]`, and the legal set
(`/terms`, `/privacy`, `/cookies`, `/dpa`, `/disclaimer`, `/subprocessors`). Misc
terminal pages: `/thank-you`, `/account-deleted`, `/unsubscribed`,
`/share/[shareId]` (public report snapshot), `/studio` (Sanity, dev-only).

---

## 10. Cross-cutting systems

| System | What to know | Spec |
|---|---|---|
| **Plaid sync** | Webhooks enqueue to `PLAID_QUEUE`; consumer syncs via `lib/plaid/sync`. Onboarding uses the durable **PlaidOnboardingWorkflow**. Cost model is per connected account/month. | [plaid-integration.md](../specs/plaid-integration.md), [workflows.md](workflows.md) |
| **Transactions & categorization** | `kind` is the cash-flow axis every aggregate keys off; `flow_role` is an orthogonal reporting tag. Splits, rules, transfer pairing. | [transactions-and-categorization.md](../specs/transactions-and-categorization.md) |
| **Budgets/goals/debts** | Envelope math, expected income, cover moves, net worth. | [budgets-goals-debts.md](../specs/budgets-goals-debts.md) |
| **Subscriptions & billing** | Two Paddle surfaces (consumer Base/Plus + coach); gating; household bundle; sponsored coach seats. All processor calls via `getBillingProvider()`; webhook `/api/webhooks/paddle` (Stripe removed 2026-06-16). | [subscriptions-and-billing.md](../specs/subscriptions-and-billing.md) |
| **Notifications & realtime** | In-app + email + push; **NotificationHub** Durable Object (one per user) drives realtime invalidation + the bell. | [notifications-and-realtime.md](../specs/notifications-and-realtime.md) |
| **AI features** | The CLAUDE.md AI table is the authoritative list of wired calls; Vectorize isolation, caching, fallbacks. | [ai-features.md](../specs/ai-features.md) |
| **Security** | Supabase identity only; explicit `user_id` filtering; encryption (`DATA_ENCRYPTION_KEY`); hash-chained audit; anomaly detection; rate limits; headers. | [security.md](../specs/security.md) |
| **Data lifecycle** | 7-day soft delete → `AccountDeletionWorkflow` hard delete; archival, retention, R2 cold storage; audit retained by design. | [data-lifecycle-and-retention.md](../specs/data-lifecycle-and-retention.md), [workflows.md](workflows.md) |
| **Background jobs** | Crons (daily 02:00 UTC, cost alerts, weekly score, nudge, monthly report…), queues, workflows, fanout. | [background-jobs-and-workers.md](../specs/background-jobs-and-workers.md) |
| **Caches** | KV caches for profile, categories, dashboard aggregates, wealth-building, coach directory, recurring/bills/income. Each has a **mandatory bust hook** — see the contract list in CLAUDE.md. `invalidateRecurringCaches` is the one hook every transaction-write path must call. | CLAUDE.md "Active Contracts" |

---

## 11. Web ↔ Mobile parity (a hard rule)

The web app and `mobile/` must stay in sync. Web uses **Server Actions**;
mobile can't call those, so **every consumer-facing Server Action has a parallel
`/api/*` route, and both call the same shared helper in `lib/mutations/`**.
Response shapes live in `schemas/api/responses.ts` (server `satisfies`, mobile
`import type`). Stable error codes are part of the contract — never rename them.
A web change isn't "done" until the mobile impact is mirrored or explicitly
deferred with a note in `mobile/docs/session-handoff.md`. Spec:
[mobile-and-api.md](../specs/mobile-and-api.md). Memories:
[mobile shared schemas], [REST mirror parity], [shared mutation helpers].

---

## 12. Local development

```bash
npm install
npm run dev                # Next dev server (note the isAbsoluteUrl dev gotcha below)
npm run preview            # production-style build (use this to test auth flows)

npm test                   # jest (NOT vitest) — web unit/integration in __tests__/
npm run lint
npx tsc --noEmit           # typecheck
# e2e/ is Playwright; mobile tests run from inside mobile/ (npx vitest run)
```

**Before reporting any task done, run tests + lint + typecheck + build**
([verify-before-complete memory]). `npm audit` before any prod deploy — resolve
high/critical.

> **Known dev gotcha:** Next 16.2.6 throws `isAbsoluteUrl is not a function` in
> the browser bundle on every page load, which can prevent login/signup
> `onSubmit` handlers from attaching in **dev**. Test auth flows via
> `npm run preview` (production build). Full detail in CLAUDE.md "Known issues".

---

## 13. Deploying

Deploys are **manual** (not auto-on-push) and **always run migrations first, to
both envs for a full deploy**. The canonical, authoritative sequence — including
the mandatory `Remove-Item -Recurse -Force .open-next` between dev↔prod targets
and "deploy the consumer AFTER the main worker" — is in
[CLAUDE.md](../CLAUDE.md) "Deploy Procedure". Don't paraphrase it; follow it.

---

## 14. Golden rules (the stuff that bites)

1. **User id from the session, never from input.** Every D1 query filters by
   `user_id` (no RLS).
2. **`kind='transfer'` vs `flow_role`** — a transfer-like category must be
   `kind='transfer'`; setting `flow_role` alone double-counts it as spending.
3. **Bust the cache you wrote.** Profile, categories, dashboard-agg, wealth,
   directory, recurring — each has a required hook (CLAUDE.md).
4. **`audit_log` is append-only.** Never delete/edit interior rows or recompute
   hashes; document legal erasures via `lib/audit-known-breaks.ts`.
5. **Two workers, shared secrets on both; consumer deploys after main.**
6. **Specs + docs ship with the code.** A change that leaves a spec/doc describing
   old behavior is incomplete — update the matching `specs/` file (and this doc /
   CLAUDE.md if a contract, env var, or flow changed) in the **same** change.
7. **Mobile parity is part of "done."**

---

## 15. Where to go deeper

**Engineering deep-dive (the full architecture):**
[docs/architecture/](architecture/) — system diagram, infrastructure (every binding,
queue, cron, Durable Object, Workflow), the request lifecycle + auth, the complete data
model, both clients, and end-to-end sequence diagrams. This overview is the surface
inventory; that set is how the system is wired.

Spec index + governance: [specs/README.md](../specs/README.md). Topic→spec map is
in [CLAUDE.md](../CLAUDE.md) "Where each topic lives". Operational runbook:
[RUNBOOK.md](../RUNBOOK.md). Security policy: [SECURITY.md](../SECURITY.md).
Workflows: [docs/workflows.md](workflows.md).
