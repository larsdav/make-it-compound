# Make It Compound — Project Context

## Deploy Procedure

When the user says "deploy" (to dev, prod, or both), follow this sequence exactly — no need to ask for clarification.

### Full deploy (both envs, standard order: dev first then prod)

```powershell
# 1. Clean + deploy dev (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy:dev

# 2. Deploy consumer to dev
npm run consumer:deploy:dev

# 3. Clean + deploy prod (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy

# 4. Deploy consumer to prod
npm run consumer:deploy
```

### Dev only
```powershell
Remove-Item -Recurse -Force .open-next
npm run deploy:dev
npm run consumer:deploy:dev
```

### Prod only
```powershell
Remove-Item -Recurse -Force .open-next
npm run deploy
npm run consumer:deploy
```

### Rules
- **Always** `Remove-Item -Recurse -Force .open-next` before switching deploy targets (dev↔prod). The OpenNext build appends to `.open-next/cloudflare/next-env.mjs`; stale files from a previous target cause a "Multiple exports with the same name" esbuild error.
- **Always** deploy the consumer worker after the main worker for the same env — `lib/plaid/sync.ts` runs in the consumer.
- If `npm run deploy` (prod) fails with exit code `3221226505` (Windows 0xC0000409 worker crash during static gen), retry once with a fresh `Remove-Item -Recurse -Force .open-next` — it's transient memory pressure, not a code error.
- Warnings about `duplicate-case` in `handler.mjs` and `suspicious-nullish-coalescing` are harmless pre-existing minified-bundle noise — ignore them.
- Use PowerShell syntax (`Remove-Item`, not `rm -rf`) since the shell is PowerShell on Windows.
- Never pass `--no-commit` or similar to skip env swap — the `swap-build-env.mjs` script is required to set the correct `.env.production.local` per target.



> **Changes 2026-05-29 — E2E audit fixes:**
> - **Canonical login URL enforced.** Middleware (lines 244, 359, 378) and all 28 `redirect("/auth/sign-in")` calls across `app/` now redirect to `"/login"`. The `/auth/sign-in` route remains live (existing magic-link emails still resolve) but is no longer the target for any in-app redirect. `/auth/callback` error redirect also updated.
> - **Signup page price fixed.** `app/(auth)/signup/page.tsx` was hardcoding `$108/year`; now imports `PRICE_MONTHLY_USD` / `PRICE_ANNUAL_USD` from `pricing-constants.ts` (correct: $12/mo or $99/yr).
> - **JSON-LD script tag warnings silenced.** `suppressHydrationWarning` added to the `<script type="application/ld+json">` elements in `app/(main)/contact/page.tsx` and `app/(main)/tools/retirement-calculator/page.tsx`. Both use server-side static constants — no user input, no XSS risk. React's warning fires because it sees a `<script>` during client reconciliation even though the tag is SSR-only; `suppressHydrationWarning` tells React to skip diffing it.
> - **`fmtShort` fixed in ForecastClient.** Removed the middle branch `abs >= 10_000` which was formatting $100–$999 values as `$0.5k` (confusing). Those values now fall through to the plain-dollar path (`$542`). Only values ≥ $1,000 (100,000 cents) use the `k` suffix.
> - **Migration comment numbers corrected.** `0039_entity_id_cache.sql`, `0040_entity_id_core.sql`, `0041_entity_id_ledger.sql` had internal comments saying "Migration 0024"; updated to match their actual filenames.
> - **PageShell + PageHeader committed** — `components/app/PageShell.tsx` and `components/app/PageHeader.tsx` were untracked. All 22 modified app pages that import them committed in the same pass.
>
> **Known issue — Next.js 16.2.6 browser hydration (`isAbsoluteUrl is not a function`):**
> Every page load emits `TypeError: (0 , _utils.isAbsoluteUrl) is not a function` from `node_modules/next/dist/client/app-dir/link.js:359` in the browser webpack bundle. Root cause: in the browser bundle, CJS lazy-getter initialization of `_utils.isAbsoluteUrl` in `shared/lib/utils.js` races against the first `<Link>` render, likely due to a circular dependency in the webpack graph. Server-side the export resolves correctly. The error triggers React's "unrecoverable error" path in dev mode which forces a full reload, potentially preventing client-side event handlers (e.g. the login/signup form `onSubmit`) from attaching after hydration. **Workaround:** This is a Next.js 16.2.6 internals issue; check the Next.js changelog for a patch-level fix before the next deploy. In the meantime, test auth flows in production build (`npm run preview`) where the webpack bundle differs from dev.

> **Forecast + planned events (in flight, uncommitted as of 2026-05-26):**
> - **Migration 0034 — `recurring_overrides` gains `expected_amount_cents` + `amount_tolerance_pct`.** Lets the user pin "this Netflix charge should be $15.49 ±10%" so jittered one-off charges in the same merchant group stop drifting the auto-computed median, and so variable bills (utilities, annual subs) can be budgeted against an explicit number. NULL on both columns = no override; detector falls back to observed median. Server action: `setRecurringExpectedAmount` in [app/(app)/actions.ts](app/(app)/actions.ts).
> - **Migration 0035 — new `planned_cashflow_events` table in compound-core.** One-shot or short-recurring user-entered cashflow events (vet bill, tax refund, bonus) that the recurring detector can't infer. Household-aware (`household_id NULL` = solo). `kind IN ('expense','income')`, `recurrence IN ('none','monthly')`, `occurs_on YYYY-MM-DD`. Two indexes — `(user_id, occurs_on)` and partial `(household_id, occurs_on) WHERE household_id IS NOT NULL` — keep the forecast window query flat.
> - **Forecast rewrite** ([app/(app)/app/forecast/page.tsx](app/(app)/app/forecast/page.tsx) + [ForecastClient.tsx](app/(app)/app/forecast/ForecastClient.tsx) + [actions.ts](app/(app)/app/forecast/actions.ts) + [lib/forecast.ts](lib/forecast.ts)). 12-week projection combining: recurring bills (existing), discretionary 8-week weekly avg ±1σ band, regular goal contributions averaged into outflow, and user-entered `planned_cashflow_events`. Add/edit/delete planned events inline.
> - **Both migrations applied to prod + dev D1.** Verified — `recurring_overrides` has the new columns and `planned_cashflow_events` exists in both `compound-core` (ff53caaa…) and `compound-core-dev` (a4581e9e…).
> - **Middleware change** — middleware.ts now sets `x-pathname` request header for Server Components (Next 16 dropped `x-invoke-path` on the CF runtime). Layouts that whitelist paths (e.g. `app/(coach)/layout.tsx`) read this.
>
> **Coach platform expansion (2026-05-26):**
> - **New tables landed in compound-sessions, NOT core** — `coach_action_items` (0028), `coach_messages` (0030), `coach_goal_proposals` (0031), `coach_meeting_cadences` (0032). These are coach<->client interaction data that grows linearly with engagement; keeping them off compound-core preserves the 10 GB runway. `compound-sessions` is the canonical "coach interaction" DB now; bind is `DB_SESSIONS` on both workers.
> - **`coach_profiles` ALTERs in core** (0029 + 0033) — single columns only, no growth pressure. `public_slug TEXT` (kebab-case, unique partial index) powers /c/<slug> landing pages. `brand_logo_r2_key / brand_color / brand_tagline` reserved for Pro-tier white-label (UI not yet wired).
> - **Action items live**. Coach assigns tasks per client at `/coach/clients/[id]` via [components/coach/ActionItemsPanel.tsx](components/coach/ActionItemsPanel.tsx). Client sees them as a checklist on `/app` via [components/app/CoachActionItemsCard.tsx](components/app/CoachActionItemsCard.tsx). Coach has full write; client can only flip status open<->done (separate lib code paths — `setStatusByCoach` scopes by `coach_id`, `setStatusByClient` scopes by `client_id`, so a malicious itemId is a no-op against someone else's row). Admin bypass is read-only (server actions refuse writes from admin). All mutations audit + log to `coach_access_log`. Lib: [lib/coach/action-items.ts](lib/coach/action-items.ts). Tests: [__tests__/lib/coach/action-items.test.ts](__tests__/lib/coach/action-items.test.ts) + [__tests__/app/coach/action-items.test.ts](__tests__/app/coach/action-items.test.ts).
> - **Public coach landing pages**. `/c/<slug>` renders an indexable coach profile (photo + bio + booking URL + signup CTA). Signup link pre-fills the coach's MIC code so /auth/callback auto-creates the connection — one-click acquisition from a referral link. Slug claim form on `/coach/settings` with inline validation. Reserved slugs (`admin`, `api`, `login`, etc.) blocked. Rate-limited 5 claims/IP/hour. Lib: [lib/coach/slug.ts](lib/coach/slug.ts). Tests: [__tests__/lib/coach/slug.test.ts](__tests__/lib/coach/slug.test.ts).
> - **Cross-client analytics — `/coach/insights`**. Combined net worth, aggregate savings rate, budget-health histogram, top merchants across all clients, re-auth alerts. KV-cached 15 min per coach with date-bucketed key. Capped at 100 clients sampled/run so a Pro-tier coach's render never blows the CPU budget. Lib: [lib/coach/insights.ts](lib/coach/insights.ts). Page: [app/(coach)/coach/insights/page.tsx](app/(coach)/coach/insights/page.tsx) with layout-matching skeleton at [loading.tsx](app/(coach)/coach/insights/loading.tsx).
> - **Pre-session brief wired into `/coach/clients/[id]`**. The existing `/api/coach/clients/[clientId]/session-brief` endpoint (4 h KV-cached, AI-generated talking points) now actually renders via [components/coach/SessionBriefCard.tsx](components/coach/SessionBriefCard.tsx) — lazy-loads client-side, collapsible per-client via localStorage, manual Refresh button to bypass cache.
> - **Audit + sidebar nav**. New `AuditAction` values: `coach.action_item.{created,updated,dismissed,completed,reopened}`, `client.action_item.{completed,reopened}`, `coach.slug.{claimed,released}`. New `ResourceType`: `coach_action_item`. Sidebar gains "Coach Insights" link for coach/admin roles.
> - **Migrations to apply** (in order, to compound-sessions then compound-core):
>   - `npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0028_coach_action_items.sql`
>   - `npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0030_coach_messages.sql`
>   - `npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0031_coach_goal_proposals.sql`
>   - `npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0032_meeting_cadence.sql`
>   - `npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0029_coach_slug.sql`
>   - `npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0033_coach_branding.sql`
>   - Repeat each with `compound-sessions-dev` / `compound-core-dev` for dev.
> - **Bulk cohort outreach — shipped 2026-05-26 (same day)**. `/coach/outreach` lets a coach pick a cohort (inactive 14d/30d, needs-reauth, no-budget-this-month, goal-at-risk), draft a template, preview an AI-personalized sample for the first recipient, and dispatch up to 30 emails in one go. Hard rate-limit: 1 bulk send per coach per calendar day. AI personalization (toggle, default on) uses `llama-3.1-8b-instruct-fast` and falls back to the literal template on AI failure. All emails carry `X-MIC-Email-Kind: coach-bulk` and link to the recipient's notification preferences. Lib: [lib/coach/cohorts.ts](lib/coach/cohorts.ts) + [lib/coach/bulk-email.ts](lib/coach/bulk-email.ts). Tests: [__tests__/lib/coach/cohorts.test.ts](__tests__/lib/coach/cohorts.test.ts). New AuditAction: `coach.bulk_outreach.sent` (metadata captures cohort + counts).
>
> **Coach platform — second batch (2026-05-26, same day):**
> - **Goal progress visible to coach** — [components/coach/ClientView.tsx](components/coach/ClientView.tsx) now renders a Goals section with progress bars, on-track/off-track badges, and "needs $X/mo to finish" math derived from `target_date`. Closes the gap where coaches could see transactions + balances but not whether the client was on track for the things they were saving for.
> - **Client financial snapshot PDF** — [components/coach/ClientSnapshotPdfButton.tsx](components/coach/ClientSnapshotPdfButton.tsx) generates a one-page brand-styled PDF (assets/debt/budget header strip + goals table + accounts table) for the coach to print or hand to the client. Lazy-imports `jspdf` + `jspdf-autotable` on click — no impact on the page's initial JS bundle.
> - **Compliance export** — [components/coach/ComplianceExportButton.tsx](components/coach/ComplianceExportButton.tsx) + [/api/coach/clients/[id]/compliance-export](app/api/coach/clients/%5BclientId%5D/compliance-export/route.ts) bundles 12-month session notes + access log into a multi-page PDF for the coach's CFP/AFC compliance file. Admin bypass denied (encrypted notes never reach admin). Rate-limited 10/coach/hour. Audit-logged with the requested window.
> - **Coach<->client messaging** — [lib/coach/messages.ts](lib/coach/messages.ts) (compound-sessions) + [MessageThread.tsx](components/coach/MessageThread.tsx) (shared between `/coach/clients/[id]` and the new `/app/coach-thread` page). Plaintext on purpose (D1 already encrypts at rest; anything sensitive belongs in session_notes). Two write paths (`sendByCoach` / `sendByClient`) scope independently so a malicious id can't widen access. 60 msgs/min rate-limit per coach-client pair. Coach side refuses admin bypass (read-only boundary).
> - **Goal proposals** — [lib/coach/goal-proposals.ts](lib/coach/goal-proposals.ts) + [GoalProposalsPanel.tsx](components/coach/GoalProposalsPanel.tsx) (coach) + [CoachGoalProposalCard.tsx](components/app/CoachGoalProposalCard.tsx) (client). Coach drafts → client one-clicks Accept which creates a real `compound-core.goals` row through the same shape `createGoal` uses (so the new goal lives in the existing goals UI with normal RLS + household scope). Decline + Withdraw are terminal. Accepted row stores `accepted_goal_id` so the proposal ledger links to the live goal.
> - **Meeting cadence + auto-brief cron** — [lib/coach/cadence.ts](lib/coach/cadence.ts) + [CadencePanel.tsx](components/coach/CadencePanel.tsx) on the coach client page. New daily cron [meeting-cadence.ts](src/workers/cron/meeting-cadence.ts) runs inside `runDailyCron`, scans `coach_meeting_cadences` for sessions in the next 24h, fires the existing brief endpoint, emails it to the coach, and stamps `last_brief_sent_at` so the next tick won't re-send. 200 sessions/run cap.
> - **White-label branding (Pro tier)** — [lib/coach/branding.ts](lib/coach/branding.ts) + [BrandingCard.tsx](components/coach/BrandingCard.tsx) on `/coach/settings`. Brand color (#RRGGBB) + tagline stored on `coach_profiles`. Read path (`getBrandingForClient`) gates on `coach_subscriptions.plan = 'pro'` so non-Pro coaches' data lingers if they downgrade-then-resubscribe, but isn't surfaced to clients. Client sidebar subtitle in `[components/portal/PortalSidebar.tsx](components/portal/PortalSidebar.tsx)` now renders "Coached by {coach name}" or the coach's tagline for Pro-tier connected clients.
> - **Transparency page update** — [/app/settings/coach](app/(app)/app/settings/coach/page.tsx) now lists the full coach-visible surface (goals + progress, action items, session notes — though those are coach-only) and explicitly calls out what's still NOT visible (email, billing, login activity, anything writable).
> - **Audit + ResourceType extensions**: `coach.compliance_export`, `coach.message.sent`, `client.message.sent`, `coach.goal_proposal.{created,withdrawn}`, `client.goal_proposal.{accepted,declined}`, `coach.cadence.updated`. New sidebar nav: "Coach Messages" on the client side.
> - **`/coach/clients/[id]` is now the full coaching cockpit**: pre-session brief → read-only ClientView (incl. goals) → snapshot PDF button — and a sidebar with action items, goal proposals, meeting cadence, messaging thread, session notes + compliance export.
>
> **Last production audit:** 2026-05-19 — see [docs/production-audit.md](docs/production-audit.md). 60 items verified/fixed, 9 deferred with rationale, 1 critical bug fixed (cross-DB account deletion).
>
> **Standing decisions from the audit:**
> - **No cookie consent banner.** Only auth/session cookies (essential) + Cloudflare Web Analytics (cookieless). Disclosed at `/cookies`.
> - **Sentry: server/worker capture is live** (consumer-worker `withSentry` + main-worker forwarding via `lib/log.ts`); **client-side Sentry deferred** (covered by `error.tsx` digests). Workers tail covers structured logs.
> - **API error shape:** `{ error, code?, issues? }` via `lib/api-error.ts`. All NEW `/api/*` routes MUST use the `apiError()` helper.
> - **`apiError()` migration is incremental** for the 22 existing routes — migrate as touched.
> - **Subscription-status KV cache deferred** until 1k+ MAU.
> - **Pre-GA action items:** generate `public/og-image.png` (1200×630), `apple-icon.png`, `icon.svg`; add `npm audit --audit-level=high` job to CI; verify all 13 Resend template IDs.

> **Changes since 2026-05-26 — table splits, Plaid Enrich scaffolding, fund projections:**
> - **Two new D1 databases.** `compound-cache` (global cross-user cache rows — `merchant_intelligence`, `fund_metrics`, `fund_metrics_audit`) and `compound-notifs` (per-user `notifications`, hot-write path). Bound as `DB_CACHE` / `DB_NOTIFS` on both workers (main + consumer). Schemas in [src/db/schema/cache.sql](src/db/schema/cache.sql) + [src/db/schema/notifs.sql](src/db/schema/notifs.sql).
> - **Tables moved off compound-core to free its 10 GB runway:**
>   - `notifications` → compound-notifs (migration 0020 dropped it from core after backfill + code cutover; `lib/notifications.ts` + `notifyUpcomingBills` / `notifyCoachesWithoutSubscription` all read/write `DB_NOTIFS`).
>   - `budget_reallocations` → compound-audit (migration 0021 creates it on audit, 0021b drops from core; `coverFromCategory` writes to `DB_AUDIT` outside the core `.batch()` with best-effort error handling because the audit insert is the ledger, not the live state).
> - **Plaid Enrich is live in prod (no feature flag).** [lib/merchants/intelligence.ts](lib/merchants/intelligence.ts) + [lib/plaid/enrich.ts](lib/plaid/enrich.ts) + [src/workers/cron/enrich-drain.ts](src/workers/cron/enrich-drain.ts) all wired and unconditionally run. Plaid sync calls `lookupMany` + `ensurePlaceholder` so cache-misses insert `pending` rows that the drain cron picks up. Drain cron capped at 250 rows/day ($0.50/day at $2/k). Dev safely no-bills because `PLAID_ENV=sandbox` routes enrich calls to `sandbox.plaid.com` (free).
> - **Investment holdings + 10/20/30y projection.** New `account_holdings` table in compound-ledger (migration 0023, unique on `(account_id, symbol)`) + `fund_metrics` in compound-cache (migration 0022). On any manual investment account on `/app/accounts`, the "Holdings & Projection" expander surfaces a symbol typeahead (`/api/funds/search`), per-holding Add/Edit/Remove, and a low/expected/high band per year computed from the cached CAGR + ±1σ annualized stdev. `upsertHolding` ([app/(app)/actions.ts](app/(app)/actions.ts)) calls `fetchAndStoreSymbolMetrics` inline so the projection appears on the next render instead of waiting up to 24h for the drain cron.
> - **Market-data provider: Yahoo Finance + FMP profile fallback.** FMP retired their v3 endpoints 2025-08-31 (now 402 on `/quote` + `/historical-price-eod`); free tier no longer has the historical surface we need. Switched [lib/funds/fmp.ts](lib/funds/fmp.ts) (filename retained for git history) to Yahoo `query2.finance.yahoo.com` endpoints: `/v7/finance/quote`, `/v8/finance/chart` (10y/1d), `/v1/finance/search`. Fallback to FMP `/stable/profile` (which IS on FMP Basic free) when Yahoo returns empty — fallback yields name + price + type but no CAGR; daily cron retries Yahoo the next morning. Module requires `User-Agent` header on Yahoo calls. **Use `query2` not `query1` — `query1` 401s from Cloudflare Worker outbound IPs.**
> - **Fund-metrics drain cron** ([src/workers/cron/fund-metrics-drain.ts](src/workers/cron/fund-metrics-drain.ts)) runs inside `runDailyCron`. 120 symbols/day budget (2 Yahoo calls each, well under any reasonable rate limit). Priority asc, oldest-first within same priority. Re-queues `ok` rows older than 7d at priority=9 for refresh.
> - **`/api/funds/search` does NOT auto-queue placeholders.** Earlier draft inserted a `fund_metrics` row for every Yahoo /search hit, which spammed the cache (~51 rows from one typeahead session). Fixed — placeholders are only inserted when a holding is actually saved via `upsertHolding`.
> - **`/api/funds/holdings?account_id=…`** returns the caller's holdings + cached metrics in one round-trip. `lookupMany` reads `fund_metrics`; cache misses surface as `metrics: null` so the UI can show "data fetching" without a follow-up request.
> - **Env vars:** `FMP_API_KEY` (secret, optional — fallback path) added to `CompoundEnv` + `ConsumerEnv` + `DailyCronEnv`.
> - **Memory aid:** Yahoo blocks empty UA; always send a browser-like UA. `query1` and `query2` are NOT interchangeable from CF — prefer `query2` for everything.
>
> **Changes since audit (2026-05-21):**
> - **Resend webhook + email_events retention.** Webhook at `/api/webhooks/resend` (Svix-verified) records every email lifecycle event into `email_events`. On `email.sent` it also bumps `email_send_counters` — and the local `trackEmailSend()` in `lib/email.ts` now skips itself when `RESEND_WEBHOOK_SECRET` is set, so the webhook is the single source of truth for usage counting. Bounces + complaints fire admin in-app notifications. Daily cron archives `email_events` to R2 (bounces/complaints at 1 year, everything else 90 days).
> - **Three previously-defined emails are now actually wired.** `sendBankConnectionSuccessEmail` fires at the end of `/api/plaid/exchange` after a successful Plaid Link. `sendUnusualActivityEmail` fires from `lib/anomaly-spending.ts` (one summary email per detection run, regardless of how many categories spiked). `createResendClient()` now also reads from the Cloudflare context env so secrets land correctly on the Workers runtime (was failing with "Missing RESEND_API_KEY env var" in production).
> - **Stripe SDK uses fetch HTTP client.** `lib/stripe.ts` now constructs Stripe with `httpClient: Stripe.createFetchHttpClient()` — required because the SDK's default Node HTTP client doesn't work in the Cloudflare Workers runtime that OpenNext deploys to. Symptom before the fix: "Subscribe monthly" button did nothing because the checkout session call hung silently.
> - **Profile pictures.** Avatar upload at `/app/settings`. Server-side resize via the `IMAGES` binding (256×256 WebP, quality 80), stored in R2 under `avatars/<userId>-<ts>.webp`. Public read at `/api/r2/<key>` with prefix allow-list + `immutable` cache header. Sidebar + settings render through the shared `<UserAvatar>` (`components/app/UserAvatar.tsx`). Migration `0004_profile_avatar.sql` adds `profiles.avatar_r2_key`.
> - **Proactive cost-threshold alerts** (`src/workers/cron/cost-alerts.ts`, runs inside daily cron). Checks Plaid items count (500/1000/2000 tripwires), Resend usage > 80% of plan, users with > 5 active Plaid items, newly-detected orphaned Plaid items, and D1 size (8 GB warn / 9.5 GB shard). Dedup via `cost_alert_history` (one fire per (metric, threshold, period_month)). Sends to `ADMIN_ALERT_EMAIL` via Resend.
> - **Reconciliation cron** at `*/30 * * * *`. Consumer worker calls the main worker's `/api/jobs/reconcile` via `MAIN_APP` service binding. Self-heals three failure modes the webhook path can miss: stale Plaid items (>6 h since last sync), jobs stuck in `processing` (>15 min), webhook_events stuck in `received`/`processing` (>30 min). See `lib/queue/reconciliation.ts`.
> - **App-only maintenance gate.** Middleware short-circuits `/app/*`, `/coach/*`, `/admin/*` with a 503 when KV key `app:maintenance:active` is set. Marketing site is unaffected. Bypass via `?mic-bypass=<MAINTENANCE_BYPASS_TOKEN>` (sets a 24 h cookie).
> - **Email-counter increment now survives request tear-down.** `trackEmailSend` in `lib/email.ts` uses `ctx.waitUntil` so the D1 UPSERT completes after the response returns. Previously the floating promise was killed by Cloudflare Workers before the write landed — every Resend send was silently failing to increment the counter.
> - **Webhook event retention split.** Daily cron archives `processed` events to R2 + deletes at 90 d. `failed` / `dead_letter` / `received` events older than 90 d get `flagged_for_review_at` (migration `0005`) — never deleted, so ops can investigate. `markEventProcessing` is now wired into the queue worker (was dead code).
> - **CSP is now fully dynamic** — `lib/csp.ts` reads `CONSUMER_WORKER_URL` at runtime for both HTTP and WSS entries in `connect-src`. Changing the env var in `wrangler.jsonc` is sufficient; no code change needed.
> - **Nav prefetch re-enabled (2026-05-29)** — reverted the earlier `prefetch={false}` + Speculation Rules approach. Speculation Rules only apply to full-document navigations, NOT Next's client-side `<Link>` nav, so they did nothing for in-app sidebar clicks while the disabled prefetch left every navigation waiting on a server round-trip before the `loading.tsx` skeleton could even show. After a few minutes idle (cold CF Worker isolate) that round-trip became a multi-second delay. `PortalSidebar.tsx` now uses Next's default Link prefetch (warms loading boundaries → instant skeleton on click); the Speculation Rules `<Script>` was removed from `app/(app)/layout.tsx`.
> - **Profile + branding KV caches (2026-05-29)** — two new short-TTL caches reduce per-request D1 reads on the portal hot path:
>   - **Profile cache** (`profile:<userId>`, 30s) in [lib/subscription.ts](lib/subscription.ts) — `getCachedProfile`/`setCachedProfile`/`invalidateProfileCache`. Middleware serves the per-request profile row (role + onboarding/deletion gate columns + the `x-mic-profile` header fields) from KV instead of a D1 point-lookup on every navigation. **CONTRACT: any new code path that writes a cached profile column (`role`, `onboarding_completed_at`, `deletion_scheduled_at`, `full_name`, `preferred_timezone`, `avatar_r2_key`, `household_id`) MUST call `invalidateProfileCache(env.KV_CACHE, userId)`.** Already wired: deletion schedule/cancel, onboarding completion, household join/leave, invite redeem, coach approval (role), profile PATCH + server action, avatar up/delete, `adminUpdateClient`. The onboarding redirect is also guarded by the `mic-onboarding-done` bridge cookie, so a stale "not onboarded" entry can't wrongly bounce a user. Cosmetic columns tolerate the 30s TTL if a path forgets to bust.
>   - **Branding cache** (`branding:client:<clientId>`, 5min, negative results included) in [lib/coach/branding.ts](lib/coach/branding.ts) — `getBrandingForClient` is called on every portal hard-load; caching the common no-coach negative result skips the `coach_connections` lookup. Busted on coach connect/disconnect via `invalidateBrandingForClient`. Coach-side changes (plan up/downgrade, tagline edits) ride the 5min TTL — not fanned out to connected clients (cosmetic sidebar subtitle only).
> - **Portal layout reads middleware headers, not Supabase (2026-05-29)** — `app/(app)/layout.tsx` (+ `(coach)`/`(admin)` layouts) now use `getRequestUser()`/`getRequestProfile()` (middleware-stamped headers) instead of `supabase.auth.getUser()` + a D1 profile query, removing a Supabase round-trip and a D1 read from every hard load. D1 fallback retained for the rare header-missing case (dev binding race).
> - **Dashboard parallelized** — `app/(app)/app/page.tsx` consolidates 12 independent DB/KV fetches into a single `Promise.all`. `upsertNetWorthSnapshot` is fire-and-forget. Saves ~300ms per dashboard load.
> - **Reports/forecast/insights/export parallelized** — serial `await` chains replaced with `Promise.all` across `/app/reports/page.tsx`, `/app/forecast/page.tsx`, `/api/insights/latest/route.ts`, `/api/transactions/export/route.ts`.
> - **Favicon updated** — `app/favicon.ico`, `app/icon.jpg`, `app/apple-icon.jpg` are now the Make It Compound brand mark (generated via Sanity MCP → sharp conversion).
> - **`canvas-confetti` removed** — replaced with a 30-line vanilla JS particle burst in `GoalsDebtsManager.tsx`. Removes 60 KB from the client bundle. No library dependency.
> - **Worker bundle baseline (2026-05-20):** main handler 11.8 MB uncompressed / **2.7 MB gzip** (well under CF 10 MB limit). Middleware 807 KB / 178 KB gzip. Framework (Next + React) accounts for ~4 MB; cannot be reduced. See "Bundle size baseline" section for client-side bundle numbers.
> - **`consumer.makeitcompound.com`** is the canonical consumer worker URL. All references updated: `wrangler.jsonc`, `lib/csp.ts` (now dynamic). The old `workers.dev` URL is fully retired.
> - **AI usage documented** — see [docs/ai-usage.md](docs/ai-usage.md) for models, surfaces, caching strategy, and cost estimates.

> **Changes since 2026-05-25 (round 3 — coach prod-readiness):**
> - **Tests for new coach surfaces.** `__tests__/app/coach/nudge-client.test.ts` (7 cases — cooldown, auth, email-resolve, audit) + `__tests__/app/coach/apply-self-serve.test.ts` (6 cases — auto-approve, audit, rate-limit). 809/809 tests pass.
> - **`/admin/applications` UI relabelled** for the self-serve era: two sections now render — "Stuck in pending" (rare, recovery only) + "Recently signed up" (last 25 approved, with per-row Suspend = reject-with-reason). Page title + heading updated to "Coach signups". Approve flow kept for the rare mid-flow-failure recovery case.
> - **First-run welcome card.** `components/coach/WelcomeCard.tsx` renders on `/coach` for coaches with zero connected clients. Dismissed via `localStorage` (`mic-coach-welcome-dismissed`), `useSyncExternalStore` so SSR doesn't flash. Shows the coach's MIC-XXXXXX code with a copy-to-clipboard button + a three-step "what to do first" list linking to settings + invite.
> - **Coach dashboard loading skeleton.** Replaced the generic spinner at `app/(coach)/loading.tsx` with a layout-matching skeleton (header bar + 4 stat cards + 5 table rows). Includes `aria-busy="true"` and `aria-live="polite"` for screen readers.
> - **A11y + theme tightening on coach UI:** ClientsTable search input got a `<label>` + `sr-only` + focus ring + dark-mode classes; table got `aria-label`; "no results" state got `role="status"`. CoachAvatarUpload buttons got `min-h-[44px]`, `aria-busy`, dark-mode hover states, and a meaningful `alt` on the photo. WelcomeCard already had `role="region"` + `aria-labelledby`.
> - **Avatar upload rate-limit.** `/api/coach/avatar` now caps at 10 uploads/coach/hour via the in-process `rateLimit` helper. 429 response when exceeded. Bumps on POST only; DELETE is unmetered.
> - **AuditAction `ResourceType` extended** with `"coach_profile"` and `"client"` so the new audit entries typecheck cleanly. (Avatar update/delete + nudge events were already in `AuditAction`.)
> - **Caching/perf review:** no urgent issues. `/coach` already uses Promise.all for the 4 entry queries + 3 enrichment queries; `/coach/settings` parallelizes its 2 queries; `gateForApp` is a pure function. At expected scale (<200 coaches, 20-30 clients each) the D1 read cost is negligible — KV cache deferred until measurable contention.
> - **Security posture:** all new routes/actions have auth + role/relationship checks before any data touches. `/api/coach/avatar` validates auth + approved-coach + size + mime + rate-limit. `nudgeClient` re-runs `assertCoachAccess` server-side. Apply form is IP rate-limited (3/day) + Zod-validated. Audit entries written for every state change.

> **Changes since 2026-05-25 — coach-first pivot + self-serve coach signup:**
> - **Self-serve coach signup.** `/coaches/apply` auto-approves on submit — no admin review gate. `submitCoachApplyForm` chains `submitCoachApplication` → `approveCoachApplication` and sends `sendCoachApprovedEmail` immediately. Marketing CTAs renamed from "Apply to Join" → "Sign Up as a Coach". Form button is now "Sign Up as a Coach"; success state says "You're in." `/admin/applications` is now a moderation surface, not a gate. See the rewritten "Coach signup flow (self-serve)" section below.
> - **Coach bundling (verified).** `gateForApp()` (`schemas/domain/subscription.ts`) already grants `/app/*` access to any user with `coach_subscriptions.status IN ('active','trialing')` — coaches get Compound included in every plan. Client cap (10 / 30 / unlimited) only counts `coach_connections` rows; the coach's own app data is not a slot. Middleware already fetches both subscription rows and passes them to `gateForApp` (`middleware.ts:413+`). No code change needed.
> - **Coach activation reminder cron.** Added `notifyCoachesWithoutSubscription` to `runDailyCron`. Emails once per coach when they're 7+ days approved with no active `coach_subscriptions`. Dedup via `KV_CACHE` key `coach:activation_reminder:<coachId>` (1-year TTL). New email `sendCoachActivationReminderEmail` in `lib/email.ts`.
> - **Coach directory avatar upload.** `POST/DELETE /api/coach/avatar` mirrors `/api/profile/avatar` but writes to `coach_profiles.avatar_r2_key` (separate from the personal sidebar avatar). Uses `env.IMAGES.transform()` for 256×256 WebP, stored at `coach-avatars/<coachId>-<ts>.webp`. R2 proxy allow-list (`app/api/r2/[...key]/route.ts`) extended with `coach-avatars/` prefix. UI: `components/coach/CoachAvatarUpload.tsx` mounted at top of `/coach/settings`.
> - **Coach dashboard filter chips + nudge button.** `/coach` table extracted into client component `app/(coach)/coach/ClientsTable.tsx`. Filter chips: All / Active 7d / Needs attention / Inactive 30+ (counts shown). Name-search input. Per-row "Nudge" button visible for clients with no activity in 14+ days — fires `nudgeClient` server action (`app/(coach)/coach/actions.ts`) which sends `sendCoachNudgeEmail` via Resend. Rate-limited to 1 nudge per (coach, client) per 7 days via `audit_log` lookup on `action='coach.nudge_sent'`. Per-action audit entries: `coach.nudge_sent`, `coach.activation_reminder_sent`, `coach.avatar.update`, `coach.avatar.delete` (added to `AuditAction` enum in `lib/audit.ts`).
> - **/coach/onboarding plan comparison.** Tier grid (Starter $49 / Growth $99 / Pro $199) + "every plan includes" checklist now render above the BillingActions buttons. A fresh-approved coach no longer lands on a bare buy-now screen.
> - **/coach/settings: directory fields.** Booking URL + short bio (≤200 chars) + long bio + avatar now all editable. These power the in-app `/app/find-a-coach` card — without booking_url the "Book a free intro call →" button stays hidden.
> - **Coach-aware sidebar.** `PortalSidebar.tsx` subtitle is route-aware ("Coach Dashboard" on `/coach/*`, "Admin Console" on `/admin/*`, "Client Portal" everywhere else). Coach-only nav items added: Invite Clients, Coach Settings, Coach Billing. `(coach)/layout.tsx` now passes `isCoach` to the sidebar so the items render.
> - **Legacy /coach/[customerId] route deleted.** `/coach/clients/[id]` (with session-notes panel) is the canonical client view.
> - **Marketing pivot to coach-first.** Home, /pricing, /about, /contact, /for-coaches rebuilt to lead with the B2B coach pitch; individuals are a secondary CTA. /work-with-me, /book, /courses deleted. See "Standing decisions" note at top + 2026-05-25 callout in Business Overview.

> **Changes since 2026-05-22 — categorization memory + rave-feature batch:**
> - **Household-scoped category memory (migration 0013).** `category_rules` gained `household_id` + `pattern_normalized` columns + a partial unique index on `(COALESCE(household_id, user_id), pattern_normalized)`. Manual re-categorization (`updateTransactionCategory`) writes the rule to the household scope so spouses don't re-teach each other; back-apply runs across the household scope with the normalized merchant LIKE. Rule lookups in `lib/plaid/sync.ts` read household-scoped rules and match on the normalized key, so jittered merchant names (`AMZN MKTP US*1A2B3` vs `*9X8Y7`) hit the same rule.
> - **Merchant normalization** (`lib/merchants/normalize.ts`). Idempotent helper that uppercases, strips Plaid prefixes (`POS DEBIT`, `CHECKCARD`, etc.), trailing date stamps, asterisk/hash order IDs, and 4+ digit terminal codes. Used by `category_rules`, `recurring_overrides` (read + write, with back-compat for legacy raw keys), and all three recurring detectors (`computeRecurring` / `computeAllRecurring` / `computeRecurringIncome`) so jittered variants collapse to one entry. Each aggregate carries a `display` field with the most recent raw name so the UI keeps showing "Amazon" not "AMZN MKTP US".
> - **Few-shot AI categorization.** `categorizePlaidTransactions` accepts an `examples` parameter; sync passes the user's top 5 longest rule patterns as `merchant → category` examples in the prompt. Anchors the 3B model on per-user preferences without fine-tuning. Memory hits skip AI entirely and store `ai_confidence='high'`.
> - **Low-confidence UI affordance.** `transactions.ai_confidence` column is now read into `/app/transactions` and surfaced as a subtle "✨ Check category" badge on `confidence='low'` rows. Manual recategorization bumps confidence to 'high' on the touched row + all back-applied rows, so the badge clears immediately.
> - **Recurring KV invalidation on category change.** `invalidateRecurringCaches(userId, env)` busts `recurring:*` / `bills:*` / `income:*` for the household scope on `updateTransactionCategory` + `bulkUpdateTransactionCategory` + `applyCategorizationRules` so the dashboard never shows stale icons/colors for up to 25h.
> - **Cover from another category (migration 0014).** `budget_reallocations` table + `coverFromCategory` server action. Overspent budget rows on `/app/budget` show a "Cover →" button → `CoverFromCategoryModal` lets the user pull funds from another category. Atomic two-row UPDATE + audit ledger insert in a single D1 batch. Household-scoped. New `AuditAction` value `"budget.cover"`.
> - **Subscription price-hike + wasted-subs banner.** `/app/subscriptions` computes a `priceChange` field per subscription (median of prior 5 months vs latest month, threshold 10% + $1) and a `stale` flag (no charge within `frequencyMonths × 1.5`). `SubscriptionsClient` surfaces both as inline badges AND as a top-of-page "found money" rollup ("3 subscriptions went up — $14.50/mo more").
> - **Merchant logos (migration 0015).** `transactions.merchant_logo_url` column populated during Plaid sync from `merchant_intelligence` (Plaid Enrich) — prefers Enrich's `logo_url`, then Enrich's `brand_logo_url`, then Plaid's transaction-level `logo_url`. `MerchantAvatar` (client component, `components/app/MerchantAvatar.tsx`) renders the logo with onError fallback to the category emoji. Used by `TransactionRow` and the top-merchants section on `/app/analytics`.
> - **Round-up "weekly win" card.** Dashboard component (`components/app/RoundupCard.tsx`) shows the cents the user would have saved if every purchase in the last 7 days had been rounded up to the next whole dollar. "Apply →" writes a `savings_goal_contributions` row via `applyRoundupToGoal` action — no banking ops needed. Auto-hides when no goals are eligible or the total is $0.
> - **Safe-to-spend lib helper** (`lib/safe-to-spend.ts`). Budget-based variant alongside the existing income-based dashboard computation. Pure + tested. Reserved for future use on `/app/budget` header.
> - **Manual investment accounts.** `/app/accounts` shows quick-add tiles (401(k), IRA, Roth IRA, Brokerage, HSA) when the user has no investment-type accounts yet. Each tile pre-fills the existing manual-account form with `type='investment'`, `subtype='other'`, and a sensible name. Net worth math already includes investment accounts so this completes the picture without paying Plaid's $0.45/account Investments fee.
> - **Top merchants on /app/analytics.** New section aggregates the current month's spending by normalized merchant key, renders top 10 with logo + spend bar + transaction count.
> - **Bill due-date in-app reminders.** `notifyUpcomingBills` runs inside `runDailyCron` — for each user with activity in the last 60 days (cap 500/run), checks `computeAllRecurring` for monthly bills with `typicalDay` in the next 3 days that haven't been seen this month, inserts a `notifications` row with deterministic id `bill_due_<sha256-prefix>` + `INSERT OR IGNORE` so re-runs in the same month don't spam.


## Business Overview
**Brand:** Make It Compound
**App:** Compound — the budgeting product
**Type:** SaaS budgeting app with optional financial coaching, plus content + courses
**Audience:** Middle-income families
**Mission:** Empower middle-income families to take control of their finances — building the knowledge, habits, and confidence to turn everyday dollars into lasting wealth.
**Brand voice:** Motivational, energetic, approachable — not intimidating or overly corporate

### Naming conventions

| Term | Use it for |
|---|---|
| **Make It Compound** | The overall brand, the coaching business, the content platform |
| **Compound** | The budgeting app product, specifically |

Both live at `makeitcompound.com` under the same Next.js project. Marketing copy should preserve the natural relationship between the two without over-explaining it.

**Correct:**
- "Compound is the budgeting app from Make It Compound"
- "Start your free trial of Compound"
- "Connect your Make It Compound coach inside Compound"

**Incorrect:**
- ~~Make It Compound App~~ (too long)
- ~~The Compound App~~ (unnecessary article)
- ~~MIC Compound~~ (acronym feels corporate)
- Don't replace "Make It Compound" with "Compound" — they coexist intentionally

### Home page section structure

The `/` home page (in `app/(main)/page.tsx`) is composed of these sections in order — coach-first as of 2026-05-25:

1. **Hero** — Coach-first headline "Your clients' real numbers — live, in one dashboard." Primary CTA `Apply to Join` (→ `/coaches/apply`), secondary `See How It Works`
2. **Social proof bar** — "Built for coaches by a coach · Read-only client access · Encrypted session notes"
3. **Problem** — Spreadsheet / Self-report / Catch-up problems (all framed from the coach's POV)
4. **How It Works** — Apply → Invite clients → See live data (`#how-it-works` anchor)
5. **Feature split** — Coach features (green card, primary) + Client features (white card, secondary)
6. **Security** — encryption, read-only by design, Plaid trust
7. **Pricing** — Three coach tiers (Starter/Growth/Pro, $49/$99/$199) (`#pricing` anchor)
8. **Individuals (secondary)** — "Just for me?" — single self-serve trial CTA at $12/mo
9. **FAQ** — 8 questions, accordion (`Accordion` component, collapsed by default)
10. **Final CTA** — Apply to Join + Try It as an Individual

Pricing display values live in **`app/(main)/_home/pricing-constants.ts`** — `PRICE_MONTHLY_USD`, `PRICE_ANNUAL_USD`, `PRICE_ANNUAL_SAVINGS_PCT`, `TRIAL_DAYS` (individual / consumer pricing). Coach-tier prices are sourced from `STRIPE_COACH_*_PRICE_ID` env vars and currently hard-coded on the home + `/pricing` + `/for-coaches` pages (Starter $49, Growth $99, Pro $199). If those numbers change, update all three pages.

### `[PLACEHOLDER]` markers

The marketing pages use `[PLACEHOLDER: …]` inline in both copy and code comments for anything that needs replacing before launch:

- Hero screenshot (`/images/screenshot.png` used as a stand-in — should become a coach-dashboard shot)
- Pricing finalization notes

To find every placeholder: `grep -rn "\[PLACEHOLDER" app/ components/`. All must be resolved before going live — see pre-deployment checklist.

---

## Architecture Overview

This is a single Next.js project that serves **one product with two purchase paths**:

| Brand | Make It Compound — the company |
|---|---|
| **Product** | **Compound** — the budgeting app |
| **Primary buyer** | **Coaches / advisors / planners** — pay $49 / $99 / $199 per month via `coach_subscriptions` to access the `/coach/*` dashboard. Their subscription includes their own Compound consumer app. |
| **Secondary buyer** | **Individuals** — pay $12/mo or $99/yr via `subscriptions` to use `/app/*` on their own. May connect a coach at any time. |

Everything lives at `makeitcompound.com`. The marketing site leads with the coach pitch; individuals are the secondary self-serve path.

| Zone | Path | Description |
|---|---|---|
| Marketing site | `/` | Coach-first home, `/about`, `/pricing`, `/for-coaches`, `/coaches/apply`, blog, resources, `/signup`, `/login`, `/contact` |
| Customer app | `/app/*` | Budgeting app — requires active or trialing consumer subscription OR an active coach subscription (coach plans bundle the consumer app) |
| Coach platform | `/coach/*` | B2B coach dashboard — requires role coach/admin AND approved `coach_profiles` AND active `coach_subscriptions` row |
| Platform admin | `/admin/*` | User + subscription + coach management — requires role admin AND email match `ADMIN_EMAIL` |

The marketing site drives coach applications first and self-serve signups second. Users log in via magic link and land in the `/app/*` budgeting experience; approved coaches additionally see `/coach/*`. Auth is handled by Supabase. Financial data is pulled via Plaid.

---

## Tech Stack

| Layer | Tool |
|---|---|
| Hosting | Cloudflare Pages |
| Frontend | Next.js (App Router) + Tailwind CSS |
| Language | TypeScript (strict mode) |
| CMS/Blog | Sanity |
| Auth | Supabase (magic link) |
| Database | Supabase (PostgreSQL) |
| Financial data | Plaid (transactions) |
| Courses | Teachable (external) |
| Booking | Calendly (embedded) |
| Email marketing | ConvertKit or Beehiiv |
| Video | YouTube (embedded, not self-hosted) |
| Payments | Stripe (subscriptions) |
| Error tracking | Sentry (server/worker via consumer-worker `withSentry` + main-worker forwarding) + Workers tail logs + `error.tsx` digests; client-side Sentry deferred |

---

## Site Structure

```
/                    → Home (coach-first pitch, individuals secondary)
/pricing             → Coach plans primary ($49/$99/$199) + individual plans secondary ($12/$99)
/signup              → Self-serve account creation (handles ?invite=<token>)
/login               → Magic-link sign in
/about               → Company story, what we believe, who we serve
/blog                → SEO content, financial guides (Sanity CMS)
/resources           → Free tools, calculators, lead magnets
/for-coaches         → Deeper sales page for Compound for Coaches
/coaches/apply       → Public coach-application form
/contact             → FAQ + contact methods (apply / email / social)
/studio              → Sanity Studio (dev only, blocked in prod)

/app                 → Compound app root (requires consumer subscription)
/app/dashboard       → Main budgeting dashboard
/app/accounts        → Connected bank accounts
/app/transactions    → Transaction list and categorization
/app/budgets         → Budget setup and tracking
/app/settings        → User settings
/app/settings/coach  → Connect to / disconnect from a coach
/app/onboarding      → First-time setup flow

/coach               → Coach dashboard (requires approved coach_profiles + active coach_subscriptions)
/coach/onboarding    → Plan selection (post-approval, pre-subscription)
/coach/clients/[id]  → Read-only client view + session-notes side panel
/coach/clients/[id]/notes → Full session-notes editor (coach-private)
/coach/invite        → Send and manage client invitations
/coach/settings      → Coach profile + accepting-clients toggle
/coach/settings/billing → Stripe checkout + Customer Portal

/admin               → Platform overview (combined consumer + coach metrics)
/admin/users         → All users
/admin/coaches       → All coaches + per-coach drill-in
/admin/applications  → Pending coach applications (approve/reject)
/admin/orphaned-items → Plaid Items belonging to cancelled subscriptions
/admin/audit         → Audit log
```

---

## Authentication Flow

- Magic link only — no passwords
- Supabase handles magic link generation, delivery, and session management
- After clicking magic link → lands on `/app/dashboard`
- If new user → redirected through `/app/onboarding` first
- Sessions expire after 120 minutes of inactivity (sliding) with a hard 12-hour absolute lifetime cap — enforced by middleware via the HMAC-signed `mic-activity` cookie (`<issued>.<last_active>.<sig>`). A client-side `IdleWatcher` mounted in every portal layout shows a "you're about to be signed out" toast 1 minute before idle expiry and force-logs-out the tab if no activity. Logout broadcasts on a `BroadcastChannel('mic-auth')` so other open tabs unmount sensitive UI immediately
- Refresh token rotation enabled — old tokens invalidated after use
- Logout invalidates session server-side, not just client-side cookie
- All `/app/*` routes protected via middleware — unauthenticated requests redirect to login

---

## Plaid Integration

- Used to connect bank accounts and pull transaction data
- Plaid Link initiated server-side — only authenticated users can generate a Link token
- Access tokens encrypted with AES-256-GCM before storage in Supabase
- Plaid item verified against authenticated user before any data is returned
- Webhook endpoint validates Plaid-Verification signature on every request

### Products requested (cost-optimised)

The Link config requests **`transactions`** only. Other Plaid products
(`auth`, `identity`, `investments`, `liabilities`) are deliberately NOT
requested because each adds to the per-Item monthly cost. If a feature
needs another product, add it to `PLAID_PRODUCTS` in `lib/plaid.ts` AND
prefer `additional_consented_products` over `products` so existing Items
don't have to re-link.

### Sync is webhook-driven ONLY

There is no scheduled polling for transactions. Sync runs only when a
Plaid webhook arrives:

- `TRANSACTIONS:SYNC_UPDATES_AVAILABLE` (modern, /sync) → enqueue
- `TRANSACTIONS:INITIAL_UPDATE` / `HISTORICAL_UPDATE` / `DEFAULT_UPDATE`
  (legacy /transactions/get-era codes) → enqueue
- The handler at `app/api/plaid/webhook/route.ts` writes a row to the
  `webhook_events` idempotency table, then sends a message to the
  `PLAID_QUEUE` Cloudflare Queue binding (`compound-plaid-queue`)
- The **Cloudflare Queue consumer worker** (`src/workers/queue-consumer.ts`,
  bound via `wrangler.consumer.jsonc`) auto-fires when messages arrive and
  calls `lib/plaid/sync` directly — no cron, no polling
- `/api/jobs/process` exists for the **reconciliation path** (drains the
  `transactions_sync_queue` D1 table for stuck/stale jobs), but is NOT
  what the webhook enqueues to
- See `lib/plaid/sync.ts` for the actual sync flavours:
  - First time (cursor IS NULL) → `/transactions/get` for **24 months** → store empty cursor
  - Every subsequent run → `/transactions/sync` with the cursor, paginate, persist after each page

**Never call Plaid from a page render or server action triggered by user
navigation.** Reads always come from the cached DB.

### Balance caching

- `accounts.current_balance_cents` + `accounts.balance_updated_at` are the
  canonical source for any balance shown in the UI.
- The dashboard, accounts page, coach view, and admin view all read from
  these columns. Zero Plaid calls on page render.
- The only path that hits Plaid for balance is `POST /api/plaid/refresh-balance`
  bound to the on-demand "Refresh" button on the accounts page. Rate-limited
  to 5/min/IP so a user mashing the button can't run up the bill.

### Item health monitoring

- `ITEM:ERROR` webhook with `ITEM_LOGIN_REQUIRED` → flip
  `plaid_items.status = 'needs_reauth'` + stamp `requires_reauth_at` and
  `last_error_at`. The `<ReauthBanner>` in `app/(app)/layout.tsx` reads
  this column on every portal page and surfaces a prominent re-auth
  prompt linking to `/app/accounts`.
- Other `ITEM:ERROR` codes → record `last_error` / `last_error_at` and let
  the next sync attempt retry.
- `PENDING_EXPIRATION` / `USER_PERMISSION_REVOKED` → flag as `needs_reauth`.
- The nightly retention Edge Function calls
  `find_stale_error_items('30 days')` to surface Items broken too long for
  manual follow-up — we never auto-revoke a broken Item because the user
  may still come back and re-auth.

### Item cleanup on subscription cancel + account delete

`lib/plaid/revoke.ts` exports `revokeAllUserPlaidItems(userId, reason)`,
which is called from:

- **Stripe webhook** on `customer.subscription.deleted` — stop paying
  Plaid per-Item for a cancelled customer
- **`hardDeleteUser`** during the final account erase

The helper calls `/item/remove` for every non-disconnected Plaid item for
the user, flips `plaid_items.status = 'disconnected'` locally regardless
of Plaid's response (Plaid tokens expire on their own, our DB must be
clean), and audit-logs each attempt with `metadata.reason` so ops can
trace why a revocation happened from the audit log alone.

### Cost dashboard

`/admin` shows:

- Active items count (rows with `plaid_items.status = 'active'`)
- Active connected accounts (`accounts.plaid_item_id IS NOT NULL` for active items)
- Needs-reauth count
- Estimated monthly cost = `active_plaid_accounts × PLAID_COST_PER_ACCOUNT`
- Cost per paying user = monthly cost ÷ count of `subscriptions.status = 'active'`

**Plaid 2026 pricing (per Plaid dashboard) — units are per CONNECTED ACCOUNT, not per Item:**

| Product | Rate | Enabled? |
|---|---|---|
| Transactions | $0.30 per connected account/month | ✅ |
| Recurring Transactions | $0.15 per connected account/month | ❌ (in-app detection covers it for now) |
| Transactions Refresh | $0.12 per successful call | ✅ (`/api/plaid/refresh-balance`, rate-limited 5/min/IP) |
| Investments Holdings | $0.18 per connected account/month | ✅ (gated by `PLAID_INVESTMENTS_ENABLED`; `additional_consented_products`) |
| Investments Transactions | $0.35 per connected account/month | ❌ TODO — see [lib/plaid/investments.ts](lib/plaid/investments.ts). Wires the `INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE` webhook + `/investments/transactions/get` sync to populate buy/sell/dividend rows into the main transactions table. |
| Enrich | $2.00 per 1,000 enrich calls | ✅ (drain capped at 250/day; sandbox routing keeps dev free) |

A typical Plaid Link brings 3-5 accounts per Item (checking + savings + CC
+ loans). At $0.30/account, a household with one Item averaging 4 accounts
costs $1.20/month — about double the legacy $0.50/Item estimate. The
admin cost dashboard reflects this. Adding Investments Holdings on a
broker Item with 3 accounts (brokerage + IRA + 401k) adds $0.54/mo.

`PLAID_COST_PER_ACCOUNT` defaults to `0.30`. Legacy `PLAID_COST_PER_ITEM`
env var is still read as a fallback so existing deploys don't break.

---

## Real-time UI updates

The portal uses two patterns to keep the UI fresh without page reloads.

### 1. Optimistic mutations + `router.refresh()`

Every user-initiated mutation should:

1. Optimistically update local component state (so the UI feels instant)
2. Call the Server Action
3. On success: rely on the action's `revalidatePath()` and call `router.refresh()` if needed
4. On error: roll back the local state and show a toast via `sonner`

Reference implementation: `TransactionRow.handleCategoryChange`. The pattern is intentionally light — no client cache library is needed because the App Router invalidates server-rendered pages via `revalidatePath`.

### 2. WebSocket invalidation for server-driven changes

For changes that happen without user action (Plaid webhook sync, Stripe webhook flipping subscription status, coach access events):

- The consumer worker owns a `NotificationHub` Durable Object keyed by `idFromName(userId)` — one DO per user, so user isolation is enforced at the routing layer (no cross-user leakage possible).
- Server-side mutations call `lib/realtime.pushInvalidate(userId, tables)` after they commit. That posts an `mic:invalidate` message to the user's DO, which fans it out to every open WebSocket connection for that user.
- Pages opt in via the **`<RealtimeMount tables={[...]} />`** helper (`components/portal/RealtimeMount.tsx`). The mount:
  - Subscribes to the `mic:invalidate` window event dispatched by `useNotificationStream` (the notifications WebSocket inside `components/portal/NotificationsBell/`)
  - Debounces a burst of events (default 500 ms) into a single `router.refresh()` — so a Plaid sync that writes 200 transactions does not trigger 200 re-renders
  - Cleans up the listener on unmount

### Adding Realtime to a new page

```tsx
// at the bottom of a server-rendered page
<RealtimeMount tables={["transactions", "accounts"]} />
```

Pick only the tables this page actually reads. Pages with too many tables will refresh more often than they need to.

### Adding optimistic-update to a new mutation

```tsx
const [value, setValue] = useState(initialValue);

async function save(newValue: string) {
  const previous = value;
  setValue(newValue);           // optimistic
  const result = await mutateAction(newValue);
  if (result?.error) {
    setValue(previous);          // rollback
    toast.error(result.error);
  }
}
```

The Server Action handles `revalidatePath()`; the rest of the page picks up the fresh data on the next render automatically.

---

## User Roles & SaaS Model

The app is a self-serve multi-tenant SaaS with an optional coach connection.

### Roles

- **customer** — self-serve user. Default for all signups. Owns their data.
- **coach** — verified financial coach. Read-only access to connected customers via `coach_connections`. No write access ever.
- **admin** — platform admin. One person (you). Locked at the app layer to `ADMIN_EMAIL`.

Legacy `user` / `client` role values exist in the enum for back-compat; migration 0021 backfills them to `customer`.

### Subscription gating

- Every `/app/*` request reads the user's row from `subscriptions` AND from `coach_subscriptions` (keyed by the same user id), then runs both through `gateForApp()`.
- Active statuses: `trialing`, `active` → allow.
- `past_due` → redirect to `/app/settings/billing` with a banner.
- `cancelled` / `paused` → redirect to `/pricing`.
- `/app/onboarding` and `/app/settings/billing` are always reachable so users can complete setup or fix payment.
- Subscription writes come from one source only: the Stripe webhook handler at `/api/webhooks/stripe` using the service-role key. Never trust client-side status.
- **Coach bundling:** Compound is included in every coach plan. If the caller has an `active` or `trialing` `coach_subscriptions` row, `gateForApp` grants `/app/*` access regardless of the consumer-subscription state. Coaches paying for the practice-management platform shouldn't ALSO pay $12/mo for the app they use to coordinate with their clients. Marketing should reflect this: "Includes your own Compound subscription." Implemented in [schemas/domain/subscription.ts](schemas/domain/subscription.ts) — the coach trial expiry is honored the same way as the consumer trial.

### Coach connections

- A customer types a coach's `MIC-XXXXXX` code in `/app/settings/coach`.
- `/api/coach/connect` validates the code (rate-limited 5 failed/hour/IP) and inserts an active `coach_connections` row.
- `/api/coach/disconnect` flips status to `removed` and the coach loses access on the next request.
- Coach view at `/coach/clients/[id]` asserts an active connection on every render and writes to `coach_access_log`.
- RLS policies use `is_coach_of(user_id)` for SELECT only. Coach cannot INSERT/UPDATE/DELETE customer data.

### Database tables added by the pivot

- `subscriptions` — one row per user. Service-role write only. Status read on every `/app/*` request.
- `coach_connections` — `(customer_id, coach_id, status)`. Partial unique index enforces one active coach per customer.
- `coach_access_log` — append-only audit of coach data accesses. Customer can read their own log.

### Stripe webhook events handled

- `customer.subscription.created/updated` → upsert subscription row
- `customer.subscription.deleted` → mark cancelled
- `invoice.payment_succeeded` → bump `current_period_ends_at`, send renewed email on `billing_reason=subscription_cycle`
- `invoice.payment_failed` → set `past_due`, send payment-failed email
- `customer.subscription.trial_will_end` → send trial-ending reminder

Idempotency: every event is deduped via `webhook_events.payload_hash = event.id`. Replays are no-ops.

### Security rules — coach data access

1. Every coach query path filters by both `coach_id = auth.uid()` AND an active `coach_connections` row. Never return customer data without both checks.
2. `/coach/*` and `/admin/*` return **404** (not 403) for unauthorized callers so the routes can't be enumerated.
3. Admin role alone is not sufficient for `/admin/*` — email must also match `ADMIN_EMAIL`.
4. Coach connection code lookups are rate-limited at the IP level. Failed lookups are audit-logged.

---

## Security Implementation

### Non-Negotiables — Always Enforce
- D1 has no RLS. Every query in app code MUST filter by `user_id`, and that `user_id` MUST come from the server-side Supabase session — never from a request body or URL param.
- Supabase service role key never referenced in client-side code — server-side only
- All secrets in environment variables — nothing hardcoded
- userId always read from the session server-side — never trusted from the request body or URL params
- All IDs are UUIDs — no sequential integers anywhere
- CORS locked to production domain and localhost only
- HTTP always redirects to HTTPS

### Encryption
- Field-level encryption on all sensitive values before storage:
  - Plaid access tokens
  - Plaid item IDs
  - Bank account masks
  - Any third-party OAuth tokens
- AES-256-GCM via Node crypto
- Encryption key stored in environment variable — never in code
- Decrypted values never logged, never returned raw to the client

### API Security
- Every protected endpoint validates session token first
- Input validation via Zod on every request body
- Responses strip excess fields — return only what the UI needs
- Error responses are generic — no stack traces, no internal field names
- Request size limits on all endpoints
- Rate limiting via Cloudflare on all routes
- `/api/health` is gated by the `x-health-token` header. Requests without a
  token, or with a wrong token, return **404 with no body** (not 401/403) so
  the endpoint cannot be confirmed to exist. The successful body is
  `{ status, timestamp }` only — no env names, no version, no error
  detail. See [docs/health-check.md](docs/health-check.md).

### Rate Limiting
- Magic link generation: max 5 requests per email per 15 minutes
- Auth endpoints: max 10 attempts per IP per 15 minutes
- Configured via Cloudflare — not application-level

### Audit Logging
Every sensitive event writes to the `audit_logs` table:
- User login and logout
- Failed login attempts
- Any read or write of financial data
- Plaid connection and disconnection
- Account deletion
- Settings changes
- Anomaly detections

Audit log schema: `id, user_id, action, resource_type, resource_id, ip_address, user_agent, timestamp, success`

### Anomaly Detection
Alerts triggered and logged when:
- 10+ failed login attempts from one IP in 10 minutes
- Single user reads 1000+ records in 60 seconds
- Plaid webhook fails signature validation
- Request attempts to access another user's resource

Alerts sent to admin email via environment variable.

### Security Headers (Cloudflare)
- Strict-Transport-Security
- X-Content-Type-Options
- X-Frame-Options
- Content-Security-Policy
- Referrer-Policy
- Permissions-Policy

---

## Database Guidelines

- **D1, not Postgres.** Auth identity comes from Supabase, but all data lives in six D1 databases: `compound-core` (live app state), `compound-ledger` (transactions + holdings + monthly summaries), `compound-audit` (audit_log + webhook_events + email_events + budget_reallocations), `compound-sessions`, `compound-cache` (global cross-user cache rows — `merchant_intelligence`, `fund_metrics`), and `compound-notifs` (per-user notifications). D1 has no RLS — every query in app code must filter by `user_id` explicitly. The server-side `getUser()` helper from Supabase Auth is the only trusted source of identity.
- **Identity rule:** never accept `user_id` from a request body or URL param. Read it from the session via `await getUser()` inside the route/Server Action and use the verified value.
- Indexes on all foreign keys and frequently queried columns
- All IDs are UUIDs
- Never use `SELECT *` — always specify columns
- Paginate all endpoints that could return large result sets
- D1 schema lives in `src/db/schema/{core,ledger,audit,sessions}.sql`; incremental migrations live in `src/db/migrations/NNNN_*.sql`. Apply remotely with:
  ```bash
  npx wrangler d1 execute <db-name> --remote --file=src/db/migrations/<file>.sql
  ```
- **No ad-hoc DDL.** Every schema change — `ALTER TABLE`, `CREATE TABLE`, `CREATE INDEX`, etc. — MUST land as a new numbered file under `src/db/migrations/`, then be applied to **every environment** (prod + dev, plus any future staging). Running raw DDL via `wrangler d1 execute "ALTER TABLE ..."` or via the MCP D1 query tool against only one env causes silent schema drift; we hit `D1_ERROR: no such column: emoji` on dev in 2026-05-23 because seven columns had been hand-ALTERed onto prod without a migration file. After applying a migration, audit the other envs with `SELECT sql FROM sqlite_master WHERE type='table' AND name=...` to confirm parity.
- **Numbering.** Use the next free `NNNN_` prefix (zero-padded, four digits). Never reuse a number — duplicate `0014_*` files broke lexical ordering once and forced a rename to `0016_*`. If two PRs racing for the same number land at once, the second one to merge must bump.

---

## Database Performance & Scale

The three tables that grow unbounded (`transactions`, `audit_log`,
`webhook_events`) are kept small via R2 archival, not partitioning. D1 has
no native partitioning, and at our query patterns + retention thresholds we
don't need it — the indexes below keep plans flat well past where archival
truncates the hot window.

### Storage model

| Table | Hot window in D1 | Cold storage |
|---|---|---|
| `transactions` (in `compound-ledger`) | last 24 months | R2 NDJSON at `archives/transactions/<userId>/<YYYY-MM>.ndjson` + permanent `transaction_monthly_summary` aggregates in D1 |
| `audit_log` (in `compound-audit`) | last 90 days | R2 NDJSON at `archives/audit/<YYYY>/<MM>/audit-*.ndjson` |
| `webhook_events` (in `compound-audit`) | `processed`: 90 days, then R2-archived + deleted; `failed`/`dead_letter`/`received`: kept indefinitely, flagged for review at 90 days | R2 NDJSON at `archives/webhooks/<YYYY>/<MM>/webhooks-*.ndjson` |
| `email_events` (in `compound-audit`) | bounces + complaints: 1 year; all other event types: 90 days | R2 NDJSON at `archives/email-events/<YYYY>/<MM>/*.ndjson` |

### Index conventions

Every owned-data table gets:
1. **Composite index on `(user_id, <time-or-sort> desc)`** — primary query
   pattern is "this user's recent rows"
2. **Composite or single-column index on every FK** — so deletes/joins don't
   sequentially scan
3. **Partial indexes for nullable lookups** — e.g.
   `transactions_plaid_idx on (plaid_transaction_id) where plaid_transaction_id is not null`

### Retention schedule

Runs nightly at 02:00 UTC inside `runDailyCron` (`src/workers/cron/daily.ts`).
No separate retention worker; archive + delete happens in the same daily
pass that monitors D1 sizes and runs cost-alert checks:

| Action | Source | Target | Threshold |
|---|---|---|---|
| Archive + delete | `audit_log` | R2 NDJSON | older than 90 days |
| Archive + delete | `transactions` (raw rows in `compound-ledger`) | R2 NDJSON + `transaction_monthly_summary` upsert | older than 24 months |
| Archive + delete | `webhook_events` (status=processed) | R2 NDJSON | older than 90 days |
| Flag for review | `webhook_events` (status in failed/dead_letter/received) | sets `flagged_for_review_at` | older than 90 days — NEVER deleted |
| Archive + delete | `email_events` (bounces + complaints) | R2 NDJSON | older than 1 year (sender reputation evidence) |
| Archive + delete | `email_events` (sent/delivered/opened/clicked/failed) | R2 NDJSON | older than 90 days |

R2 objects are not auto-deleted by the app. If 7-year compliance retention
is required, configure an R2 bucket lifecycle policy in the Cloudflare
dashboard rather than scheduling a delete job.

### Query rules — enforce in code review

- **Never `SELECT *`** on any table. Spell out the columns. (`webhook_events`'
  column list is hoisted into a constant `WEBHOOK_EVENT_COLUMNS` in
  `lib/queue/webhook-events.ts` — same trick recommended elsewhere.)
- **Always filter by `user_id` first** on user-scoped queries — the
  composite index requires it as the leading column.
- **Always set a `LIMIT`** — even on admin pages. The transactions export
  caps at 5,000; admin lists cap at 500.
- **Cursor pagination, not OFFSET.** OFFSET=N requires Postgres to read +
  discard N rows; on millions of rows that's a sequential scan. Use
  `where (date, id) < (last_date, last_id)` and `order by date desc, id desc`.

### Maximum rows per query (rule of thumb)

| Surface | Cap |
|---|---|
| `/app/transactions` page | 100 per page, paginated |
| `/app/analytics` 6-month window | 2,000 hardcoded |
| `/api/transactions/export` | 5,000 hardcoded |
| Admin user/subscription list | 500 hardcoded |
| Any single-row lookup (e.g. `assertCoachAccess`) | 1 (use `.maybeSingle()`) |

### Connection pooling

Supabase ships two connection strings:

| Connection | URL form | Use it for |
|---|---|---|
| **Transaction-mode pooler** | `*.pooler.supabase.com:6543` | All application queries via the JS client. Best for short-lived per-request work — releases connections back to the pool between statements. |
| **Direct** | `db.*.supabase.co:5432` | Migrations + long-lived admin operations + `supabase db push`. Bypasses the pooler. |

The Supabase JS client uses the REST/Realtime endpoint (`*.supabase.co`)
and never connects to Postgres directly — pooling is therefore implicit
for app code. For any process that needs raw Postgres (migrations,
analytics jobs run from a shell), use `psql "$DATABASE_URL_POOLER"` for
transaction-mode work and `psql "$DATABASE_URL_DIRECT"` only for DDL.

### Realtime scope

Realtime is intentionally narrow:

**Enabled** (migration 0022): `transactions`, `accounts`, `plaid_items`,
`transactions_sync_queue`, `subscriptions`, `coach_access_log`.

**Explicitly NOT enabled**: `audit_log`, `webhook_events`. These are
high-volume write paths that the user never needs to see live; broadcasting
their changes would just waste bandwidth.

**Transaction subscriptions are user-scoped**: the `RealtimeMount` for
`transactions` passes `filter: user_id=eq.<id>` so Postgres broadcasts only
the calling user's rows. RLS still applies as a second layer, but the filter
keeps the wire quiet at scale.

---

## Data Lifecycle

### Account Deletion (full sequence)
1. Revoke all active sessions
2. Revoke all Plaid access tokens via Plaid API
3. Delete all transactions, accounts, and financial data
4. Delete all audit logs for the user
5. Delete the user record
6. Confirm no orphaned records remain

### Bank Disconnection
1. Revoke Plaid access token via Plaid API
2. Delete associated transactions and account records
3. Log to audit_logs

### Data Retention
- Store only what is actively used — no hoarding Plaid response fields
- Plaid access tokens deleted immediately on disconnection
- Logs retained for 90 days then purged

### Transaction Archive — D1 hot window + R2 cold storage

Each D1 database is capped at **10 GB**. `compound-ledger` (transactions
table) is the only one that grows unbounded with user activity, so it
runs on a tiered storage model:

| Tier | Where | Window | Used for |
|---|---|---|---|
| **Hot** | `compound-ledger.transactions` | last **24 months** | All UI queries — filters, search (FTS5), reports, analytics, exports |
| **Permanent aggregates** | `compound-ledger.transaction_monthly_summary` | forever | Long-range analytics (>24mo) — `(user_id, month, category_key)` keyed |
| **Cold** | R2 `compound-files` | >24 months | On-demand raw history — exports + audit |

The nightly archive job (`archiveOldTransactions` in
[src/workers/cron/daily.ts](src/workers/cron/daily.ts)) runs at 02:00 UTC
inside `runDailyCron` and:

1. Finds transactions where `date < first-of-month-24-months-ago`
2. Groups by `(user_id, month)` — up to 200 groups per cron invocation
3. For each group: streams NDJSON to
   `r2://compound-files/archives/transactions/<userId>/<YYYY-MM>.ndjson`,
   upserts the per-category row in `transaction_monthly_summary`, then
   `DELETE`s the raw rows from D1. FTS5 triggers cascade automatically.
4. Bounded per-run work so the worker CPU budget is never blown — a
   first-time backlog drains over several cron ticks.

**Reading archived data:** the export endpoint
([app/api/transactions/export/route.ts](app/api/transactions/export/route.ts))
queries D1 first. If D1 is empty AND the requested month is older than
the hot window, it transparently falls back to the R2 archive. Add the
same fallback to any other code path that needs raw history beyond 24
months — `isArchivedMonth(month)` + `loadFromArchive(R2, userId, month)`
is the pattern.

**Reading long-range aggregates:** for "spending in 2022" trend charts,
read from `transaction_monthly_summary` directly. The table is tiny
(one row per user × month × category) so even unbounded growth stays
well inside D1.

### D1 size monitoring + 10 GB ceiling

`checkD1Sizes` runs daily inside the same cron and writes to KV:

| Threshold | Action |
|---|---|
| **8 GB** (warn) | `alert:db_size:<dbName>:<date>` set in KV — admin dashboard surfaces a banner |
| **9.5 GB** (shard needed) | `alert:db_shard_needed:<dbName>` set in KV with no TTL — surfaces until cleared after sharding |

At 9.5 GB the response is to shard `compound-ledger` by `user_id`-hash
into multiple D1s and update `LedgerRouter` to route per-user. The
archive job is intentionally aggressive (24-month cutoff) so we should
never hit 9.5 GB before product-market fit; if we do, the shard work is
a one-week project, not an emergency.

---

## TypeScript Guidelines

- Strict mode enabled in tsconfig — no exceptions
- No `any` types — use proper interfaces or `unknown` with type guards
- Supabase types generated from schema and used everywhere
- All Plaid API response shapes typed explicitly
- All API request and response bodies typed
- No `@ts-ignore` suppressions without a documented comment explaining why
- Zod schemas defined for all API inputs — shared between client and server where possible

---

## Error Handling

- Every API call in the frontend has loading, success, and error states
- Every server-side function has try/catch with typed error responses
- No unhandled promise rejections
- Global error boundary in the frontend catches unexpected crashes
- User-facing error messages are friendly and actionable — no technical jargon
- Plaid Link errors handled explicitly: connection failures, user cancellations, bank errors
- Supabase errors handled explicitly: connection failures, timeouts, constraint violations
- All pages have fallback UI if data fails to load
- 404 and 500 pages styled and implemented
- No stack traces or internal details ever reach the UI

---

## API Resilience

- Exponential backoff retry on all Plaid API calls (429, 500)
- Circuit breaker: 5 consecutive Plaid failures → pause 60 seconds before retry
- Request timeout limits on all external API calls
- Plaid error codes handled explicitly:
  - `ITEM_LOGIN_REQUIRED` → prompt user to reconnect
  - `INSTITUTION_DOWN` → show maintenance message
  - `RATE_LIMIT_EXCEEDED` → retry with backoff
- Graceful degradation: if Plaid is down, app loads with cached data

---

## Background Jobs

- Transaction sync is async — never blocks a user request
- Plaid webhooks enqueue to the `PLAID_QUEUE` Cloudflare Queue; the consumer worker (`src/workers/queue-consumer.ts`) auto-fires and calls `lib/plaid/sync` directly
- `transactions_sync_queue` D1 table tracks jobs for the reconciliation path (`/api/jobs/process`), not the primary webhook path
- Webhook processing is idempotent — duplicate webhooks processed only once
- Raw webhook payloads stored before processing for replay capability
- Failed webhooks retried 3 times then moved to `failed_webhooks` table with admin alert
- Reconciliation job checks for stale syncs periodically

---

## Logging

- No `console.log` in production — all logging goes through structured logging utility
- Logging utility: includes timestamp, severity, context — scrubs sensitive fields automatically
- Verbose logging in development only
- **Sentry — server/worker capture is LIVE; client-side is deferred.** The consumer worker is wrapped in `@sentry/cloudflare`'s `withSentry`; the main worker forwards `warn`/`error` events to it over the `CONSUMER` service binding via `lib/log.ts` (tagged `source_worker: "main"`), and `instrumentation.ts#onRequestError` routes Next server-side errors through that path. Direct `@sentry/nextjs` init on the main worker stays off because it pulls `@sentry/node` + `@opentelemetry/*`, which OpenNext can't bundle for Workers. Client-side Sentry (`instrumentation-client.ts`) is intentionally a no-op — browser crashes surface via `app/global-error.tsx` + per-segment `error.tsx` digests. Workers tail (`wrangler tail`) still captures structured logs at 100% sampling.
- Slow API responses tracked (threshold: 2 seconds)
- Health check endpoint at `/api/health` — gated by `x-health-token`; returns `{ status, timestamp }` only, never env or error details. Unauthorized callers see 404

---

## Performance Guidelines

- No `SELECT *` — always specify columns
- N+1 query patterns prohibited — use batch queries
- Indexes on all frequently queried columns
- Code splitting by route — each page loads only its own code
- Lazy loading for heavy components: charts, data tables, modals
- All images via `next/image` — WebP format, properly sized
- YouTube embedded via `next/third-parties` or `lite-youtube-embed`
- Supabase Realtime subscriptions unsubscribed on component unmount
- Static assets: long cache TTLs with content hashing
- Target Core Web Vitals: LCP < 2.5s, CLS < 0.1, FID < 100ms
- Target Lighthouse score: 90+ across all metrics

---

## Validation (Zod)

All schemas live in `/schemas`:
- Every API request body has a Zod schema
- Every API response from Plaid and Supabase validated before use
- All environment variables validated on startup — app fails fast if required vars missing
- Financial amounts: validated as numbers with decimal precision limits
- Dates: validated as proper formats with range checks
- All strings: maximum length limits enforced

---

## Notifications

### Email (Resend or Postmark)
Transactional emails implemented for:
- Magic link login
- Welcome after onboarding
- Bank connection confirmed
- Bank requires re-authentication
- Unusual account activity
- Account deletion confirmation
- Data export ready

All emails have plain text fallbacks.

### In-App
- Notification system for in-app alerts
- Plaid re-auth required → persistent banner
- Transaction sync errors → user-facing message with action steps
- All notifications dismissable and tracked as read/unread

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

# Resend
RESEND_API_KEY=                     # Resend API key. Must be set on BOTH workers — the main worker sends transactional emails inline (welcome, billing, Plaid), the consumer worker sends from the email queue.
RESEND_FROM_EMAIL=                  # Optional override for the from-address. Defaults to "noreply@makeitcompound.com".
RESEND_WEBHOOK_SECRET=              # Svix signing secret (whsec_...) for /api/webhooks/resend. When set, the webhook becomes the source of truth for `email_send_counters` and the inline trackEmailSend() defers to it.

# Marketing
NEXT_PUBLIC_CALENDLY_URL=
NEXT_PUBLIC_TEACHABLE_URL=
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=

# Stripe billing
STRIPE_SECRET_KEY=                  # sk_live_... (sk_test_... in dev)
STRIPE_PUBLISHABLE_KEY=              # pk_live_... — server-side reference
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=  # Set only if loading Stripe.js client-side
STRIPE_WEBHOOK_SECRET=               # whsec_... — verifies /api/webhooks/stripe
STRIPE_MONTHLY_PRICE_ID=             # price_... created in Stripe Dashboard
STRIPE_ANNUAL_PRICE_ID=              # price_... created in Stripe Dashboard

# Compound for Coaches — three B2B coach price IDs (see "Compound for Coaches" section)
STRIPE_COACH_STARTER_PRICE_ID=       # $49/mo — up to 10 clients
STRIPE_COACH_GROWTH_PRICE_ID=        # $99/mo — up to 30 clients
STRIPE_COACH_PRO_PRICE_ID=           # $199/mo — unlimited clients

# Market data (investment projections)
FMP_API_KEY=                         # Financial Modeling Prep key. Optional — used as fallback to Yahoo Finance via /stable/profile when Yahoo returns empty. Without it, Yahoo failures surface as "data unavailable" in the projection card. Free Basic tier (250 calls/day) is sufficient.

# Monitoring
SENTRY_DSN=
SENTRY_AUTH_TOKEN=
```

**Rules:**
- All secrets validated on startup via Zod — app will not start if any are missing
- `SUPABASE_SERVICE_ROLE_KEY` and `DATA_ENCRYPTION_KEY` are server-side only — never prefixed with `NEXT_PUBLIC_`
- Separate values for development, staging, and production
- Cloudflare Pages environment variables set per environment in the dashboard
- `HEALTH_CHECK_SECRET` must also be configured as a GitHub Actions repository secret (Settings → Secrets and variables → Actions) so the post-deploy smoke test can call `/api/health`. Same value in CF Pages, GitHub Actions, and the uptime monitor.

---

## Development Guidelines

- Deploy via GitHub → Cloudflare Pages (automatic on push to main)
- Use Tailwind for all styling — no CSS modules or styled-components
- Use Next.js App Router — not Pages Router
- Sanity Studio at `/studio` in dev — excluded from public in prod
- Calendly embedded as inline widget on `/book`
- Feature flags and debug modes disabled in production
- Run `npm audit` before every production deployment — resolve all high and critical issues
- Supabase types regenerated after every schema change

---

## Pre-Deployment Checklist

- [ ] All secrets set on both workers via `wrangler secret put` (main + consumer)
- [ ] Plaid environment set to production (not sandbox)
- [ ] D1 migrations applied to all four databases via `wrangler d1 execute <db> --remote --file=...`
- [ ] `npm audit` run — no high or critical vulnerabilities
- [ ] No `console.log` statements in production code
- [ ] No hardcoded secrets anywhere in codebase
- [ ] Workers tail logs reviewed for a clean window — no unexpected errors
- [ ] Health check endpoint returning 200
- [ ] All `/app/*` routes verified as protected — unauthenticated access redirects
- [ ] Account deletion flow tested end to end — database verified clean after
- [ ] Plaid webhook signature validation confirmed working
- [ ] Anomaly detection alerts confirmed sending to admin email
- [ ] robots.txt configured — `/app/*` routes set to noindex
- [ ] Privacy Policy and Terms of Service live and linked from footer and login page
- [ ] All `[PLACEHOLDER]` markers resolved — run `grep -rn "\[PLACEHOLDER" app/ components/` and replace each one (hero screenshot, testimonials, pricing finalization)
- [ ] Pricing constants in `app/(main)/_home/pricing-constants.ts` match the Stripe Dashboard products
- [ ] `STRIPE_MONTHLY_PRICE_ID` and `STRIPE_ANNUAL_PRICE_ID` env vars point to the live Stripe prices that match the displayed dollar amounts
- [x] Better Stack uptime monitors configured — health probe (prod + dev, 30s interval, `x-health-token` header) + functional monitors (homepage, login, pricing, 5min interval)
- [x] Better Stack status page live at https://status.makeitcompound.com

---

## Compound for Coaches (B2B platform)

The coach platform is the second product on this codebase. It shares
infrastructure (auth, Supabase, Stripe, Plaid) with the consumer app but
runs entirely separate billing, RLS surfaces, and user role logic.

> **Planned — Pro-tier "covers connected clients" perk (not yet implemented).**
> `coach_subscriptions.covers_client_subscriptions` exists (default 0) but is
> currently unread. Phase 1 plan: when a coach is on the Pro plan, flip the
> column to 1 in the Stripe webhook, then have `gateForApp` grant `/app`
> access to any user with an active `coach_connections` row whose coach has
> `covers_client_subscriptions = 1`. Surface "Your coach covers your
> subscription" on `/app/settings/billing` for those clients (same bundled-
> state panel pattern as the coach's own billing page). Pro pays ~$1.80/mo
> Plaid per covered client; 30 clients = $54 cost vs $199 revenue (~73%
> margin), still healthy. Per-seat metered billing for Starter/Growth
> coaches is deferred until a real coach asks — premature without pricing
> data from live customers.

### Subscription tiers + Stripe price IDs

| Plan    | Price/mo | Client cap   | Env var |
|---------|----------|--------------|---|
| Starter | $49      | 10 clients   | `STRIPE_COACH_STARTER_PRICE_ID` |
| Growth  | $99      | 30 clients   | `STRIPE_COACH_GROWTH_PRICE_ID`  |
| Pro     | $199     | unlimited (100k cap for indexing) | `STRIPE_COACH_PRO_PRICE_ID` |

Coach subscriptions live in **`coach_subscriptions`** — a separate table
from consumer `subscriptions`. The Stripe webhook handler at
[app/api/webhooks/stripe/route.ts](app/api/webhooks/stripe/route.ts) classifies
events via `subscriptionKindForPriceId()` and writes to the correct table.

### Coach signup flow (self-serve, 2026-05-25)

1. Public submits at **`/coaches/apply`** (rate-limited 3/IP/day)
2. `submitCoachApplication` creates the Supabase auth user (if absent) and
   inserts the `coach_profiles` row with `application_status='pending'`,
   storing background + motivation as `application_data`
3. **Immediately auto-approved** — `submitCoachApplyForm` chains a call to
   `approveCoachApplication(userId, userId)` which:
   - flips `coach_profiles.application_status` → `approved`
   - bumps `profiles.role` to `coach`
   - generates a `coach_connection_code` (`MIC-XXXXXX` format)
4. `sendCoachApprovedEmail` ("you're in") goes to the new coach with their
   code + link to `/coach/onboarding`. Admin also gets a notification email
   (informational only — no approval action needed)
5. Coach signs in via magic-link → lands at `/coach/onboarding`, picks a plan,
   completes Stripe Checkout
6. Stripe webhook upserts `coach_subscriptions` row, layout unblocks `/coach/*`
7. **Activation reminder cron** (`notifyCoachesWithoutSubscription` in
   `src/workers/cron/daily.ts`) emails coaches once if they're 7+ days
   approved with no active `coach_subscriptions`. Dedup via KV
   (`coach:activation_reminder:<coachId>`, 1-year TTL — one reminder ever).

The `/admin/applications` route still exists for ops visibility — applications
no longer require approval action there, but admins can suspend/revoke coaches
via the same surface. Re-approval / re-rejection helpers
(`approveCoachApplication`, `rejectCoachApplication`) remain in
`lib/coach/applications.ts` because rejected/suspended coaches can be flipped
back manually.

### Client invitation flow

1. Coach at **`/coach/invite`** enters client email + optional message
2. `lib/coach/invitations.createCoachInvitation` enforces client limit, generates
   a 32-byte hex token, inserts `client_invitations` row (expires in 7 days)
3. Email sent to client with `${SITE_URL}/signup?invite=<token>`
4. `/signup?invite=<token>` validates the token, stores it in an HttpOnly cookie
5. After magic-link auth, `/auth/callback` consumes the cookie and calls
   `redeemInvitation`, which creates the active `coach_connections` row
6. Coach gets notified the client connected

### Session notes (coach-private)

Stored in **`session_notes`** table, encrypted at rest with AES-256-GCM via
`encryptSessionNote` / `decryptSessionNote` (lib/encryption.ts — same key
schedule as legacy coaching_notes).

- RLS: SELECT/INSERT/UPDATE/DELETE for the owning coach only; admin SELECT;
  **NO client policy at all** — a hard privacy boundary
- Admin-bypass viewers (admin browsing /coach/clients/[id]) do NOT see the
  notes panel; the page redacts it and `/coach/clients/[id]/notes` 404s

### Client limit enforcement

`lib/coach/limits.enforceClientLimit(coachId)` is the single source of truth.
Two code paths must call it before adding a new `coach_connections` row:

- `lib/coach/invitations.createCoachInvitation` — pre-flight
- `lib/coach/invitations.redeemInvitation` — re-checks at redemption time
  (between issuance and acceptance the coach may have hit the cap)

Server-side ONLY. Never trust client-side counts.

### Coach platform RLS — summary

| Table | Owner read | Owner write | Public/peer read | Admin |
|---|---|---|---|---|
| `coach_profiles` | self | self (status/limit columns frozen) | approved + accepting | r/w |
| `coach_subscriptions` | self (read) | service-role only | — | r |
| `session_notes` | coach | coach | — | r (no admin write) |
| `client_invitations` | coach (read) | service-role only | — | r |

### Coach platform routes — gating cheat-sheet

| Route | Auth | Role | coach_profiles approved | coach_subscriptions active |
|---|---|---|---|---|
| `/coach/onboarding` | ✓ | coach | ✓ | not required |
| `/coach/settings` | ✓ | coach | ✓ | not required |
| `/coach/settings/billing` | ✓ | coach | ✓ | not required |
| `/coach` and everything else | ✓ | coach | ✓ | required |
| `/coach/clients/[id]/notes` | ✓ | coach (NOT admin) | ✓ | required |

Admin (`role='admin'` + `email = ADMIN_EMAIL`) bypasses ALL of the above
*except* the `/coach/clients/[id]/notes` privacy boundary.

### Plaid cost impact of the coach model

Each coach who onboards N clients adds Plaid Items (typically 3-5
accounts per Item — checking + savings + CC + loans). At the 2026
$0.30/account rate, with an average of 4 accounts per client:

| Coaches × avg clients | New accounts | New Plaid spend / mo |
|---|---|---|
| 10 × 20  | 800   | $240   |
| 50 × 25  | 5,000 | $1,500 |
| 100 × 30 | 12,000 | $3,600 |

Coach revenue at the same scale (median Growth $99/mo): $990, $4,950, $9,900.
The platform stays profitable on the coach model as long as each coach's
contracted price exceeds `avg_clients × avg_accounts × PLAID_COST_PER_ACCOUNT`.
Growth's 30-client cap × 4 accounts × $0.30 = **$36 of Plaid cost vs $99
revenue** — ~64% gross margin (down from the legacy 85% estimate because
the unit changed). Re-check by setting `PLAID_COST_PER_ACCOUNT`.

### Database tables introduced (migration 0028)

- `coach_profiles` — public-facing coach record, drives apply→approve flow
- `coach_subscriptions` — B2B billing, parallel to consumer `subscriptions`
- `session_notes` — encrypted coach-private notes
- `client_invitations` — coach→client onboarding tokens

Companion helper functions: `coach_active_client_count(uuid)`,
`coach_has_active_subscription(uuid)`, `expire_stale_client_invitations()`.

---

## Cost Monitoring

The admin dashboard at `/admin` surfaces every cost-relevant metric on
demand, and `checkCostThresholds` (`src/workers/cron/cost-alerts.ts`) emails
the admin when any threshold trips. Numbers below are *estimates* — Stripe,
Plaid, and Cloudflare invoices are the authoritative source for billing.

### Per-user cost projections (steady-state)

Assumptions: each paying user has ~1.2 Plaid Items (~4 accounts each at
2026 Plaid rate of $0.30/account/mo); Stripe US standard fees of 2.9% +
$0.30 per monthly charge; D1 + Workers + R2 absorbed under Workers Paid
$5/mo until ~10k MAU; Resend free tier 3,000 sends/mo.

| Active paying users | Plaid accounts | Plaid spend | Stripe fees (mo) | Cloudflare | Resend | **Cost / user / mo** |
|---|---|---|---|---|---|---|
| 100   | ~480    | $144     | $35      | $5     | $0     | **$1.84**  |
| 1,000 | ~4,800  | $1,440   | $348     | $5     | $0     | **$1.79**  |
| 10,000| ~48,000 | $14,400  | $3,480   | $30*   | $20**  | **$1.79**  |

\* At 10k MAU Workers Paid plus add-ons (Vectorize over-quota, KV reads) likely runs ~$30/mo.
\*\* Resend Pro 50k sends/mo.

### Automated alert thresholds

Implemented in `src/workers/cron/cost-alerts.ts`. Each `(metric, threshold,
period_month)` tuple fires AT MOST ONCE per month via the `cost_alert_history`
dedup ledger in `compound-audit`. Resetting an alert means deleting its row.

| Metric | Threshold | Source of truth | Action |
|---|---|---|---|
| Plaid Items count | 500 / 1,000 / 2,000 (tripwires) | `plaid_items` where status='active' | Email admin — re-evaluate per-account contract |
| D1 aggregate size | 8 GB (warn) | `metrics:dbSizeBytes` KV (written by daily cron) | Email admin — verify retention is running |
| D1 aggregate size | 9.5 GB (shard) | same | Email admin — begin user-hash sharding on compound-ledger |
| Resend monthly sends | 80% of plan limit | `email_send_counters.count` | Email admin — review Resend plan |
| Plaid Items per user | > 5 active | inline SQL `GROUP BY user_id HAVING > 5` | Email admin — investigate outlier |
| Orphaned Plaid Items | ≥ 1 new today | `plaid_orphaned_items` (idempotent insert per day) | Email admin — review at `/admin/orphaned-items` |
| Plaid cost share of MRR | ≥ 10% | computed (admin UI only, not alerted) | Margin warning on dashboard |

### Plaid orphan detection

- Runs daily at 02:00 UTC inside `runDailyCron` (no separate cron worker)
- Detects active `plaid_items` belonging to users with `cancelled`/`paused` subscriptions
- Inserts each new orphan into `plaid_orphaned_items` (idempotent — daily detection key)
- **Never auto-revokes** — admin manually confirms revocation at
  `/admin/orphaned-items`. The button calls `revokeAllUserPlaidItems` (same
  helper used by hard-delete and the Stripe `subscription.deleted` webhook)
- Resolved rows stay in the table as a historical audit trail

### Feature flags

Removed from the codebase (commits `5401435` + `05d3901`, 2026-05-26). The
old `lib/features.ts` + `public.feature_flags` table + `/admin/feature-flags`
admin page + `isFeatureEnabled()` callsites are all gone. Runtime toggling
moved to **Cloudflare Flagship** (binding `FLAGS` in [wrangler.jsonc](wrangler.jsonc),
app id in dash → Flagship). The binding is declared but currently has no
in-code readers — re-introduce a thin wrapper around
`env.FLAGS.getBooleanValue(key, defaultValue, { targetingKey: userId })`
when the first gated feature lands.

### Bundle size baseline

Run `npm run analyze` to regenerate the interactive treemaps (uses webpack
because @next/bundle-analyzer isn't Turbopack-compatible yet). Reports
write to `.next/analyze/{client,nodejs,edge}.html`.

#### Cloudflare Worker bundle (server-side)

Baseline (recorded 2026-05-20, Next 16.2.6):

| Bundle | Uncompressed | Gzip | CF limit |
|---|---|---|---|
| Main worker (`handler.mjs`) | 11.8 MB | **2.7 MB** | 10 MB ✅ |
| Middleware (`handler.mjs`) | 807 KB | **178 KB** | 10 MB ✅ |

Worker bundle composition: ~4 MB is Next.js + React framework (unavoidable);
~4 MB is app page/chunk code; ~1.4 MB is third-party SDKs (Stripe, Supabase,
Sanity — all server-only). `serverExternalPackages` does not work in the CF
Workers context because there is no filesystem at runtime — everything must
be bundled by OpenNext.

The main lever for future worker size reduction is moving to a lighter
framework or splitting into multiple workers — both deferred until needed.

#### Client-side bundles

Baseline (recorded 2026-05, Next 16.2.6, webpack target):

- **Total client `.next/static/chunks/` size:** ~11 MB raw (~3 MB gzipped)
- **Largest individual chunks:**
  - `72d7f31f.*.js` (2.3 MB) — Sanity Studio. Only loaded at `/studio`,
    which is dev-gated; doesn't affect production-user payload.
  - `8280.*.js` (1.6 MB) — Sanity Studio shared.
  - `2841.*.js` (772 KB) — Recharts. Loaded on `/app/analytics` only.
  - `a4634e51.*.js` (500 KB) — jsPDF + autotable. Loaded on the PDF
    export path only.
  - `1660.*.js` (496 KB) — Plaid Link client.
- **Framework baseline:** 188 KB.

**Target maximum** for any *user-route* first-load JS: **300 KB gzipped**
(roughly 900 KB raw). Routes currently inside the budget: marketing pages
(`/`, `/about`, `/pricing`), auth pages, and most `/app/*` pages.

**Routes that exceed the target** (acceptable because lazy-loaded behind
explicit user action):
- `/app/analytics` — Recharts
- `/app/transactions/export` — jsPDF
- `/studio/*` — Sanity Studio (dev-only)

**Dependencies over 50 KB to keep an eye on:**

| Dep | Size (min) | Used at | Lighter alternative |
|---|---|---|---|
| `sanity` + studio | 2.3 MB | `/studio` (dev only) | none — keep gated |
| `recharts` | 770 KB | `/app/analytics` | `chart.js` (~250 KB) or roll thin SVG charts |
| `jspdf` + autotable | 500 KB | PDF export | **Keep client-side (decision 2026-06-01).** Server-side via Cloudflare Browser Rendering was evaluated and deferred: the chunk is already lazy-loaded behind an explicit export click and never hits any user route's first-load budget, so the perf rationale is hollow — while Browser Rendering adds a recurring paid add-on, ~1–3s render latency, and a new failure mode on the coach **compliance** export path that currently works. Revisit ONLY on a product trigger (a coach wants prettier/branded compliance or snapshot PDFs) or if client-side jsPDF starts failing (e.g. mobile memory on huge exports); if so, scope it to the coach PDFs only and consider `pdf-lib` (runs in Workers, no paid browser) before Browser Rendering. |
| `react-plaid-link` | 490 KB | `/app/accounts` Link button | none — required by Plaid |
| `next-sanity` | ~120 KB | blog rendering | none — required |
| `stripe` | ~100 KB (server) | `/api/webhooks/stripe` | server-only, no client impact |
| `plaid` (SDK) | ~150 KB (server) | webhook + sync | server-only, no client impact |
| `papaparse` | ~50 KB | CSV import (`CsvImport.tsx`) | already lazy-loaded via `await import()` — no action needed |
| ~~`canvas-confetti`~~ | ~~60 KB~~ | **removed 2026-05-20** | replaced with vanilla JS particle burst in `GoalsDebtsManager.tsx` |

When adding a new dependency over 50 KB minified, audit it: does the route
already exceed the user-route target, or is it lazy-loaded behind an
explicit user action? If neither, find a lighter alternative.

---

## AI Features

All AI features use **Cloudflare Workers AI** via the `env.AI` binding, routed through
**Cloudflare AI Gateway** (`AI_GATEWAY_URL`) for caching, analytics, and rate limiting.
Vector search uses **Cloudflare Vectorize** (`compound-embeddings` index, 768-dim BGE).

Full details — models, surfaces, caching, cost estimates — in [docs/ai-usage.md](docs/ai-usage.md).

### Quick reference

> **Dead AI modules removed (2026-06-01).** `lib/ai/spending-summary.ts`, `lib/ai/tax-suggest.ts`, `lib/ai/session-summary.ts`, and `lib/ai/session-note-summary.ts` were deleted — they routed through the gateway but had **zero callers** anywhere in the app (orphaned duplicates). The live "weekly spending insight" is `lib/ai/insights.ts` (`generateInsight`), NOT the old `spending-summary.ts`. The `/app/taxes` page uses local `TAX_LINES` constants + manual tax-line routes, never an AI suggester. No coach save path ever called `summarizeSessionNote`. Barrel exports in `lib/ai/index.ts` updated. The table below is the authoritative list of AI features that actually fire — anything not listed here is not wired.
>
> **Financial Q&A removed + health-narrative made lazy (2026-06-01, cost-at-scale pass).**
> - **Financial Q&A deleted.** The `/api/chat/financial` route was already disabled (returned 404) with `FinancialChatCard` commented out of the dashboard. Removed `lib/ai/financial-qa.ts` (two AI calls/question — classify + narrate), the route, the component, and both test files. If re-introduced, cache the `classify` step separately — it depends only on question text + category names, not financial data, so it's far more cacheable than `narrate`.
> - **Budget-health narrative is now lazy.** The weekly-score cron (`src/workers/cron/weekly-score.ts`) used to generate a one-sentence AI narrative for **every** scored user every Monday — the bulk of its AI cost, and most users never open the dashboard that week. Now the cron stores `narrative = NULL`; the narrative is generated on the **first** `/api/health-score/latest` read (`lib/ai/health-narrative.ts`) and persisted back to the row (`UPDATE … WHERE narrative IS NULL`, scoped by user_id+score_date). The AI call only fires for users who actually view their score. Switched the model from `8b-instruct-fast` → `3b-instruct` (one templated sentence doesn't need 8b). This is the pattern to copy for any other per-user-cron narrative (e.g. monthly_report) if its cost grows. The cron's `BATCH = 200` user cap still applies — fixing that to process all users will multiply nudge/monthly-report AI cost linearly, so make those lazy too before lifting the cap.

| Feature | Model | Where | Cached? |
|---|---|---|---|
| Transaction auto-categorization | `llama-3.2-3b-instruct` | Plaid queue consumer | No |
| Weekly spending insight | `llama-3.1-8b-instruct-fast` | Dashboard card (`lib/ai/insights.ts`) | KV 7 days |
| Forecast narrative | `llama-3.1-8b-instruct-fast` | `/app/forecast` low weeks | KV 7 days |
| Anomaly narration | `llama-3.1-8b-instruct-fast` | Notification + email | No |
| Re-engagement email copy | `llama-3.1-8b-instruct-fast` | Email queue consumer | KV 7 days |
| Budget-health narrative | `llama-3.2-3b-instruct` | **Lazy** — generated on first `/api/health-score/latest` read, persisted to the row (`lib/ai/health-narrative.ts`) | DB (per user/week) |
| Mid-month nudge subject | `llama-3.2-3b-instruct` | Nudge cron → email | No (per-user prompt) |
| Monthly report narrative | `llama-3.1-8b-instruct-fast` | Monthly-report cron → email + `/app/reports` | No (per-user prompt) |
| Coach session brief | `llama-3.1-8b-instruct-fast` | `/coach/clients/[id]` | KV 4h |
| Coach bulk outreach personalization | `llama-3.1-8b-instruct-fast` | `/coach/outreach` | No |
| Semantic transaction search | `bge-base-en-v1.5` + Vectorize | Transaction search bar | Vectorize index |
| Sanity content search | `bge-base-en-v1.5` + Vectorize | Marketing site search | Vectorize index |
| Teen budget summary | `llama-3.1-8b-instruct-fast` | Family share link | KV 1 month |

### AI rules

- **User isolation in Vectorize is mandatory.** Every `env.VECTORIZE.query()` call MUST include `filter: { userId: { $eq: userId } }`. There is no row-level security in Vectorize — the filter is the only thing separating users.
- **All AI calls must have a deterministic fallback.** Never block page render or a critical path on an AI call. If the model fails, show a templated message.
- **Privacy:** financial transaction data stays inside Cloudflare's network. Workers AI does not log requests by default. Session notes are encrypted at rest before any AI summary is stored.
- **Estimated total cost:** ~$10–20/month at 1k MAU, ~$80–150/month at 10k MAU.

---

## Mobile API surface (iOS + Android parity)

The native apps consume the same REST `/api/*` routes the web app uses,
authenticated via `Authorization: Bearer <supabase-jwt>` (Supabase JS SDK
on the device → existing bearer path in `lib/auth/api-user.ts`). The web
app continues to use Server Actions; mobile cannot call those, so every
mobile-relevant action has a parallel REST mirror.

### Mobile-only routes (new in branch `claude/mobile-app-audit-ios-android-yW2rB`)

| Route | Purpose |
|---|---|
| `GET  /api/mobile/boot` | Single cold-start payload: user, profile, subscription, gate decision, unread count, server time |
| `GET  /api/mobile/version` | Soft + hard upgrade gate. Reads from KV `mobile:version:{ios,android}`; returns `{ minimum, latest, storeUrl, blocked, updateAvailable, message?, maintenance? }`. Public (pre-auth) |
| `POST /api/devices/register` | Upsert FCM/APNs token for the caller. `{ platform, token, appVersion? }` |
| `POST /api/devices/unregister` | Idempotent delete by `{ token }` |

### Server Action ↔ REST mirror map

Mobile parity routes for every consumer-facing action in `app/(app)/actions.ts`:

| Server Action | REST mirror |
|---|---|
| `createAccount` | `POST   /api/accounts` |
| `renameAccount` | `PATCH  /api/accounts/[id]` (rename-only: body has just `name`) |
| `updateAccount` | `PATCH  /api/accounts/[id]` (full body) |
| `deleteAccount` | `DELETE /api/accounts/[id]` |
| `updateTransactionCategory` / `updateTransactionNote` | `PATCH  /api/transactions/[id]` |
| `createTransaction` | `POST   /api/transactions` (income stored as negative cents) |
| `deleteTransaction` | `DELETE /api/transactions/[id]` (`is_manual=1` in WHERE — Plaid rows protected) |
| `bulkUpdateTransactionCategory` | `POST   /api/transactions/bulk` `{ op:"categorize", ids, categoryId }` |
| `bulkDeleteTransactions` | `POST   /api/transactions/bulk` `{ op:"delete", ids }` |
| `updateCategory` / `archiveCategory` | `PATCH  /api/categories/[categoryId]` (folds both via `archived` field) |
| `upsertBudgets` | already covered by `PUT /api/budget` |
| `copyLastMonthBudget` | `POST   /api/budget/copy-last-month` |
| `coverFromCategory` | `POST   /api/budget/cover` (stable error codes: `same_category`, `missing_from`, `missing_to`, `insufficient`) |
| `deleteBudget` | `DELETE /api/budget/[id]` |
| `applyRoundupToGoal` | `POST   /api/goals/[goalId]/roundup` (clamps to target, returns `{ completed, newTotal }`) |
| `upsertNetWorthSnapshot` | `POST   /api/net-worth/snapshot` (month computed server-side) |

**Pattern:** SQL is deliberately duplicated between the Server Action and
the REST mirror today — both converge on the same cache-invalidation
helper (`invalidateAccountsForUser`, `invalidateCategoriesForUser`,
`invalidateRecurringCaches`). When the mobile surface stabilises, extract
a shared `lib/` helper that both call. Action ↔ route drift is the main
maintenance risk until then.

**Cross-user safety on every mirror:** `WHERE user_id = ?` (or
household-scoped `sharedResourceWhere`) is mandatory. No-row-matched
returns 404 (not 403) and fires `detectUnauthorizedAccess` so probes show
up in the anomaly log.

### Native push pipeline

- **Token registration:** `/api/devices/register` writes to the `device_tokens`
  table (migration `0018`).
- **Dispatch:** `lib/notifications.ts` `notify()` appends a fire-and-forget
  call to `dispatchPushIfTokens` (in `lib/notifications/push.ts`) after the
  in-app row insert + WebSocket fanout. Unconditional — no feature flag (the
  whole `lib/features.ts` / `feature_flags` system was removed on main, moved
  to Cloudflare Flagship which has no in-code readers). The dispatch no-ops
  when the user has no registered `device_tokens`, so calling it for every
  notification is safe for web-only users.
- **Transport:** FCM HTTP v1 (covers Android natively + iOS via FCM→APNs
  proxy). One credential, one path. Auth via `FCM_SERVICE_ACCOUNT_JSON`
  wrangler secret — a service-account JSON, base64-encoded OR raw.
- **Dead-token pruning:** dispatcher deletes rows on `UNREGISTERED` /
  `INVALID_ARGUMENT` so the next notification doesn't retry them.
- **Coalescing:** `collapseKey` is set to the notification `type` so a
  phone offline for an hour doesn't buzz five times on reconnect.

### Universal Links + App Links

- `public/.well-known/apple-app-site-association` — iOS. `[PLACEHOLDER:TEAMID]`
  must be replaced with the 10-character Apple Developer Team ID before
  release.
- `public/.well-known/assetlinks.json` — Android. SHA-256 fingerprint of
  the Play upload key must be filled in.
- `next.config.ts` pins both files to `Content-Type: application/json` +
  1-hour cache. Apple silently drops the association if the MIME is wrong.

### Native client (apps/mobile)

The Expo / React Native client lives in `apps/mobile/` as its own
package. It's excluded from the web's tsconfig + jest scopes — run
its tests from inside the directory:

```bash
cd apps/mobile
npm install
npm test          # jest-expo, ~5 component + util suites
npx expo start    # boots the dev client
```

Stack: Expo SDK 52 + React Native 0.76 + `expo-router` + Supabase JS SDK
+ `expo-notifications` + `expo-secure-store` (refresh-token storage). EAS
Build / Update / Submit is preconfigured in `apps/mobile/eas.json`.

The mobile app talks to this same Workers backend over the bearer-auth
path — every `/api/*` route works exactly as the web does, just with
`Authorization: Bearer <supabase-jwt>` instead of cookies. See
`apps/mobile/README.md` for what's implemented and what's deferred.

### Pre-launch checklist for mobile

- [ ] Apply migration 0018 (`device_tokens`) to all four D1 envs (migration
      0019 seeded the now-removed `mobile_push_enabled` flag — no longer needed)
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Fill in iOS team ID + Android SHA-256 in `public/.well-known/*`
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV with real values
- [ ] Verify Universal Links via Apple's CDN validator
- [ ] Send a test push to a real device to confirm the FCM path (push is
      unconditional — no flag to flip)
- [ ] App Store Reader-exemption form filed (or StoreKit fallback ready)

---

## Out of Scope (for now)

- On-site payment processing
- Custom course platform
- SMS-based MFA (TOTP only if MFA added)
- ~~Native mobile app~~ — REST-mirror surface now complete; client app is the next workstream
```