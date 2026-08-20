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
| Coach invoicing (v1 track-only): services/retainers, invoice lifecycle, recurring generator, Pro-plan gate | [specs/coach-payments.md](specs/coach-payments.md) |
| Transactions, splits, category `kind`/`flow_role`, rules | [specs/transactions-and-categorization.md](specs/transactions-and-categorization.md) |
| Budgets, expected income, cover, goals, debts, net worth | [specs/budgets-goals-debts.md](specs/budgets-goals-debts.md) |
| Home-value (AVM) property valuation, provider abstraction, refresh cron | [specs/home-value-integration.md](specs/home-value-integration.md) |
| Account tax buckets, HSA vault, FIRE plan (/app/plan), waterfall, what-if | [specs/financial-planning.md](specs/financial-planning.md) |
| Budget methods (Plan Ahead, zero-based, 50/30/20), setup flows, coach method cards, method-aware AI summaries | [specs/budget-methods.md](specs/budget-methods.md) |
| AI surfaces, models, caching, fallbacks, Vectorize isolation | [specs/ai-features.md](specs/ai-features.md) |
| In-app + email + push, NotificationHub DO, realtime invalidation | [specs/notifications-and-realtime.md](specs/notifications-and-realtime.md) |
| Activity ledger (DAU/retention), Progress surface, streaks/badges, send windows, push priming | [specs/engagement-and-progress.md](specs/engagement-and-progress.md) |
| Account deletion, archival, retention, R2 cold storage | [specs/data-lifecycle-and-retention.md](specs/data-lifecycle-and-retention.md) |
| Identity rule, encryption, audit, anomaly, rate limits, headers | [specs/security.md](specs/security.md) |
| Six D1 DBs, migration discipline, query rules, sharding | [specs/database-and-migrations.md](specs/database-and-migrations.md) |
| Consumer worker, crons, queues, workflows, fanout | [specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md) |
| REST mirror surface, bearer auth, native push, shared schemas | [specs/mobile-and-api.md](specs/mobile-and-api.md) |
| Home/pricing/blog/resources, Sanity, legal acceptance, naming | [specs/marketing-content-legal.md](specs/marketing-content-legal.md) |

Operational/architectural references also live under `docs/` (ai-usage, api,
cold-start-and-worker-split, competitive-matrix, data-retention, db-split-plan,
health-check, ledger-sharding-runbook, product-analytics, runbook (disaster
recovery — root `RUNBOOK.md` is routine ops), scale-roadmap, workflows), plus
`README.md`, `RUNBOOK.md`, `SECURITY.md`. (`docs/infrastructure.md` and
`docs/background-jobs.md` are now redirect stubs → `docs/architecture/`.)
**New devs start with [docs/app-overview.md](docs/app-overview.md)** — the
whole-app front door (zones, every UI surface, flows) that links into the
specs. For the engineering deep-dive (system diagram, infrastructure/bindings/crons,
request lifecycle, full data model, both clients, end-to-end sequence diagrams) see
**[docs/architecture/](docs/architecture/)**.

**Compliance:** the ISO/IEC 27001:2022 ISMS (scope, SoA, risk assessment,
policies, registers) lives in **[compliance/iso27001/](compliance/iso27001/)**
and the SOC 2 readiness pack (system description + Trust Services Criteria
matrix, cross-referenced to the ISMS) in **[compliance/soc2/](compliance/soc2/)**.
These are change-coupled like specs — a change that alters a documented control
updates the matching compliance doc in the same change. Certification-conformity
evidence still pending is tracked in
[compliance/iso27001/registers/corrective-actions-log.md](compliance/iso27001/registers/corrective-actions-log.md).

---

## Brand (2026-06-11 rebrand — brand sheet is law)

All colors come from **`lib/brand.ts`** (web) or **`packages/shared/brand.ts`**
(mobile — identical mirror; mobile can't reach `lib/`). **Never hardcode a hex
value in a component.** The full palette + visual spec is
`/public/brand/brand-sheet.html` (source assets in `/logo`); primary is
Evergreen `#0E5A41`, with Pine/Mint/Gold accents.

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

## Mobile (`mobile/` — full web parity)

Greenfield Expo SDK 54 rebuild at **`mobile/`** + **`packages/shared`** (shared
web↔mobile types/schemas/utils; replaced the deleted `apps/mobile/`). **Before
any mobile work read [docs/architecture/06-mobile-app.md](docs/architecture/06-mobile-app.md)**
— it owns the stack, navigation, API layer (`mobile/lib/api.ts`), theming, and
the full load-bearing conventions (FlashList-not-FlatList, `CurrencyInput`,
`expo-secure-store`, `messageForError`, 44pt targets, named skeletons,
`trackEvent`, the new-screen checklist). Build state + release gotchas:
[mobile/docs/session-handoff.md](mobile/docs/session-handoff.md); deliberate
web-only non-goals: [mobile/docs/web-parity-gaps.md](mobile/docs/web-parity-gaps.md).

- **`mobile/` is NOT an npm workspace** (own `node_modules` + lockfile;
  hoisting breaks NativeWind v3 against the web's Tailwind v4). Verify with
  `cd mobile && npx tsc --noEmit && npx vitest run && npx expo export --platform ios`.
- Footguns to enforce in review (full set in 06-mobile-app.md §7): **`DateField`
  only** (never an inline Android datetimepicker — it mounts a one-shot dialog);
  **budget target editors operate on the RAW target** (`budgetedCents −
  rolloverCents` — prefilling compounds rollover on save); **new aggregate
  fields mobile reads are `.optional()`** (older app build degrades, not NaN);
  **coach screens never write client data**; **theme-dynamic `colors` — read
  inside render, never snapshot into a module-level constant**.
- **Mobile auth Turnstile (the 2026-06-28 "iOS couldn't log in" gotcha).** The
  Supabase project has native CAPTCHA **enabled**, so EVERY `supabase.auth.*`
  call from mobile MUST carry a real token. Two silent login-breakers, both
  enforce-in-review: **(1)** `EXPO_PUBLIC_TURNSTILE_SITE_KEY` must be set in
  **every** EAS build profile in [mobile/eas.json](mobile/eas.json)
  (`development`/`preview`/`production` — not production-only). A profile missing
  it renders no widget, sends the `"dev"` sentinel → `captchaToken: undefined` →
  Supabase rejects `captcha_failed` — now surfaced distinctly on the login
  screen via `isSupabaseCaptchaError`, NOT the old masked "email and password
  don't match." **(2)** The WebView widget `baseUrl` is pinned to the
  **production** origin in `mobile/components/auth/Turnstile.tsx`, NOT
  `EXPO_PUBLIC_API_URL` — the dev value (`dev.makeitcompound.com`) is behind
  Cloudflare Access and isn't a Turnstile hostname, so dev/preview builds host
  the widget on prod and use the prod Supabase project + prod site key.
  `EXPO_PUBLIC_*` inlines at BUILD time → any key/profile change needs a rebuild
  (or EAS Update), never just a JS reload.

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

Every loading state uses a skeleton — never a spinner, never null, never blank
(both platforms, 2026-06-11). The skeleton is a **wireframe of the real screen**:
same sections/order/approximate dimensions and a realistic number of list rows
(5 transactions / 4 budget categories / 7 clients) so content "fills in" rather
than swapping a different-looking UI. **Spinner exceptions (the only ones):**
inside a button, and a list-footer pagination `ActivityIndicator` on mobile (the
mobile boot gate uses `BootSkeleton`).

- **State machine:** `isLoading` (no cached data) → named screen skeleton;
  loaded-but-empty → `EmptyState`; error → `ErrorState` with retry; refetch with
  data on screen → keep the data (RefreshControl/inline). Never show "No X yet"
  while the first fetch is in flight.
- **Adding a screen:** build its skeleton in `skeletons/screens/` mirroring the
  loaded layout exactly → return it from the `isLoading` branch (mobile) / the
  route's `loading.tsx` (web). Never a generic `<Skeleton className="h-4 w-full" />`
  strip at the screen level.
- Component inventory + primitives: web `components/ui/skeleton.tsx` +
  `components/skeletons/screens/` (one per route); mobile
  `mobile/components/ui/Skeleton.tsx` + `mobile/components/skeletons/`. Detail in
  [docs/architecture/05-web-app.md](docs/architecture/05-web-app.md) +
  [docs/architecture/06-mobile-app.md](docs/architecture/06-mobile-app.md) §6.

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
- **`Failed to provision remote R2 bucket "make-it-compound-opennext-cache" … 401` is TRANSIENT — do NOT rebuild (2026-08-20).** Only the prod script runs `opennextjs-cloudflare deploy`, which populates the R2 incremental cache before uploading; `deploy:dev` is a plain `wrangler deploy --env dev` and never exercises this path, so a green dev deploy says nothing about it. The 401 comes from the bucket-existence check and looks exactly like a missing R2 scope — **it usually isn't**. Confirm with `npx wrangler r2 bucket list` (lists the bucket = auth is fine; note `wrangler whoami` does NOT enumerate an R2 scope even when access works, so its output is not evidence either way). The failure happens AFTER the build and BEFORE the worker upload, so the prod build in `.open-next` is still good: retry with **`npx opennextjs-cloudflare deploy` alone** — it reuses that build and skips the ~20-minute rebuild `npm run deploy` would redo. Don't clean `.open-next` first; that's what forces the rebuild.
- Warnings about `duplicate-case` in `handler.mjs` and `suspicious-nullish-coalescing` are harmless pre-existing minified-bundle noise — ignore them.
- **`"minify": true` in `wrangler.jsonc` is load-bearing (2026-07-21).** The main worker crossed Cloudflare's 10 MiB compressed upload limit (error 10027); wrangler's minify pass brings it to ~7.7 MiB gzipped (+ ~0.75 MiB wasm/fonts). Never remove it, and if a deploy fails with 10027 again the bundle has genuinely outgrown the headroom — trim before deploying.
- Use PowerShell syntax (`Remove-Item`, not `rm -rf`) since the shell is PowerShell on Windows.
- Never pass `--no-commit` or similar to skip env swap — the `swap-build-env.mjs` script is required to set the correct `.env.production.local` per target.

---

## Active Contracts & Known Issues

Live, must-follow rules. The full behavioral context for each is in the linked
spec; these are the short enforce-in-review versions kept in always-on context.

**Active contracts (enforce in review).** One line each; full behavioral context
in the linked spec.

- **Billing-provider abstraction.** All processor interaction via `getBillingProvider()`
  ([lib/billing](lib/billing)) — outbound SDK + inbound `parseWebhook → CanonicalBillingEvent`;
  never reach a processor SDK directly. **Paddle is the SOLE provider** (Stripe removed
  2026-06-16; `getBillingProvider()` THROWS on `BILLING_PROVIDER=stripe`). Paddle provider
  ([lib/billing/providers/paddle.ts](lib/billing/providers/paddle.ts)) is LIVE and verified
  in production (2026-07-07; historical cutover findings: [docs/billing-provider-paddle-findings.md](docs/billing-provider-paddle-findings.md)).
  Single-writer is PER-PROVIDER since 0149 (2026-07-27): `/api/webhooks/paddle` is the only writer
  of `billing_provider='paddle'` rows + all `coach_subscriptions`; `syncAppleSubscription`
  ([lib/billing/apple/sync.ts](lib/billing/apple/sync.ts) — fed only by `/api/webhooks/apple` +
  `POST /api/billing/apple/verify`) is the only writer of `'apple'` rows; `syncGoogleSubscription`
  ([lib/billing/google/sync.ts](lib/billing/google/sync.ts) — fed only by
  `/api/webhooks/google-play` (RTDN via Pub/Sub push, OIDC-verified) +
  `POST /api/billing/google/verify`) is the only writer of `'google'` rows. Each writer REFUSES
  any other provider's LIVE ref-carrying row (Sentry, never auto-resolved); lapsed rows + the
  ref-less bootstrap trial are takeover-able in any direction. Store payloads are HINTS — state is
  always re-fetched from the store's server API (Apple: ES256, prod↔sandbox fallback MANDATORY —
  App Review buys in sandbox against prod; Google: SA-OAuth `purchases.subscriptionsv2.get`,
  classification keys on the `(productId, basePlanId)` PAIR — products `base`/`plus`, base plans
  `monthly`/`annual`). **Google MUST acknowledge within 3 days or Play auto-refunds** — the sync
  acks right after a granting write; an ack failure fails the webhook event so Pub/Sub redelivery
  retries it. No referral grants and no renewal emails on store rows; comp columns clear on
  takeover like Paddle. **Apple is LIVE (approved + released 2026-08-01; prod Server API +
  webhook round-trip verified same day).** Google server + Android PlanPicker + web guards in
  tree 2026-08-01; dark until `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` is set — remaining: Play Console
  products/merchant profile, Pub/Sub topic + OIDC push subscription, license-tester matrix (G5).
  Full contract: [specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md)
  §Store billing + [docs/apple-iap-plan.md](docs/apple-iap-plan.md). Ref cols stay `billing_*_ref`. **Sole exception — comp grants (2026-07-24, 0148):**
  complimentary accounts (full access + Plus, no Paddle sub, lifetime until revoked) are written
  ONLY by [lib/billing/comp.ts](lib/billing/comp.ts) (`grantComp`/`revokeComp`), never by hand.
  `comp_reason IS NOT NULL` is the flag — never infer comp from `plan='legacy_free'` alone. The row
  is otherwise a NORMAL granting row (`legacy_free`/`active`/`plus`, both refs NULL), so no gate,
  tier, cron or reaper needs a comp branch; comp is a REPORTING distinction only. Comp is ALWAYS
  Plus (no `comp_tier` — `plan_tier` carries it) and has NO expiry (an unswept expiry column reads
  as enforced when it isn't). `grantComp` refuses a live Paddle sub (`has_paid_subscription`);
  `revokeComp` refuses a non-comp row (`not_comped`) and is access-only (no
  `applyCancellationLifecycle`, no winback email); the webhook CLEARS the comp columns when a real
  sub lands on the row (clears only — a webhook never grants a comp). Comp the household OWNER to
  cover a whole household via the existing bundle. Admin surface: the `Comp` column on
  `/admin/users` (`adminSetComp`, reason required, audited on refusals too). **Coach plan supersedes the coach's own personal consumer sub:**
  on a coach sub's transition into paid `active`, the webhook auto-cancels + prorated-refunds
  (`provider.refundProratedRemainder` → `cancelImmediately`) the coach's redundant personal
  `subscriptions` row (never while trialing / on renewal; the resulting cancel webhook does the
  DB write — no hand-edit; the cancel is guarded separately from the refund, so a cancel failure
  after a successful refund still notifies/audits with truthful copy — see the spec).
  **`subscription_deleted` is bundled-access-guarded (2026-07-07):** after the row write it checks
  `isEntitledToApp(env, userId, null)` (own sub excluded) and, when the user is still covered
  (coach bundle / household / sponsored seat), SKIPS Plaid revoke + `applyCancellationLifecycle` +
  the generic cancellation email — so the supersede cancel never severs the coach's banks or
  stamps their budget cancelled. **Unknown-classified prices** (`productKind==='unknown'`) are
  dropped + Sentry-alerted by BOTH sub handlers, never misfiled into either table. **Referral
  rewards (2026-07-07, growth WS-9)** are granted BY the webhook when a referred consumer sub
  turns paid-`active` (`grantReferralRewardIfEligible` — claim-first idempotent) and applied as
  provider-side single-cycle discounts via `provider.applyReferralDiscount`; the webhook stays the
  sole `subscriptions` writer. **Sandbox-verified 2026-07-13** — the original `recur: false`
  payload was REJECTED by Paddle (`subscription_one_off_discount_not_valid`: only recurring
  discounts attach to subs); the reward is now minted `recur: true` +
  `maximum_recurring_intervals: 1` (one cycle, then Paddle drops it — payload pinned by
  `__tests__/lib/billing/referral-discount.test.ts`)
  ([specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md) §Referral program).
  The coach-refers-coach arm (2026-07-09) mirrors this exactly for `coach_subscriptions`
  (`grantCoachReferralRewardIfEligible`, parallel `coach_referrals` table 0127, monthly-only
  100% discount — same spec section, same shared discount call). **Discount application is
  single-slot-aware (2026-07-10):** a Paddle sub holds ONE discount, so `applyReferralDiscount`
  SKIPS (never overwrites) an occupied slot — a checkout promo is never destroyed; a provider
  FAILURE fires an in-app admin alert (`notifyAdminOfReferralDiscountFailure` — never
  auto-retried; repair manually via `rewarded` rows with `*_discount_applied = 0`); the annual
  cap is enforced atomically inside the claim UPDATE; notification copy branches per outcome
  (annual plans get "one month's value off your next renewal", never "a free billing cycle").
  **Deferred referrer rewards (2026-07-13, 0136):** a referrer side missed at grant
  (`no_paid_sub`/`existing_discount`, persisted in `*_discount_outcome`) is QUEUED, not
  forfeited — `applyDeferredReferrerRewards`/`applyDeferredCoachReferrerRewards` re-apply it
  from the same webhook active-status hook (after the grant); `provider_error` and NULL
  (pre-0136) outcomes are never auto-retried. Share-surface tiles lead with the cumulative
  `totalCount` (additive/optional on REST), never bare `pendingCount` (it DROPS on conversion). **Webhook
  dedup is status-aware (2026-07-01):** a duplicate delivery only short-circuits as a true no-op
  when the prior row is `processed`/`processing`; `failed`/`received` events REPROCESS on retry
  (never treated as a permanent duplicate), and `dead_letter` is acked but raises a distinct
  Sentry alert. ([specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md))
- **Platform-admin billing + tier bypass (2026-07-06; mobile gate fixed 2026-07-06;
  churn teardown fixed 2026-07-07).**
  Paired founder overrides, all scoped to the single `ADMIN_EMAIL` account (same
  two-signal `isPlatformAdmin`/`isPlatformAdminById` check as the coach-gate admin
  bypass — never widen any of these to a bare `role='admin'` check): **(1)**
  `middleware.ts`'s subscription gate never blocks the admin (`isFounderAdmin`
  short-circuits the deny branch) so a cancelled/lapsed personal `subscriptions`
  row can't lock the admin out of `/app/*`. **(2)** `resolvePlanTier`
  ([lib/billing/tier.ts](lib/billing/tier.ts)) always returns `'plus'` for the
  admin so every Plus-gated feature stays open even with no paid/granting sub —
  the admin lookup runs only when the billing tier would otherwise be `'base'`,
  fails closed on error. **(3)** `app/api/mobile/boot/route.ts` (the mobile
  equivalent of `middleware.ts` — mobile never runs the web middleware) applies
  the same `isPlatformAdmin` short-circuit to its own `gateForApp` result before
  returning `gate`/`gateReason` to the native app. **(4)** `isEntitledToApp`
  ([lib/billing/entitlement.ts](lib/billing/entitlement.ts)) — the churn-TEARDOWN
  decider behind the Paddle webhook's cancellation guard, the daily entitlement
  reaper, and the cost-alerts orphan detector — ends with the same
  `isPlatformAdminById` short-circuit, so a founder cancellation never revokes
  their Plaid items or runs the cancellation lifecycle. (1)–(4) are independent
  code paths — a bypass added to one does NOT cover the others; (3) was missing
  until 2026-07-06 (the admin's cancelled Paddle sub showed a "Your Subscription
  Needs Attention" Paywall on mobile while web stayed unaffected), and (4) until
  2026-07-07 (the 2026-07-06 incident: the cancellation webhook's inline revoke
  called Plaid `/item/remove` on all four of the founder's live bank Items —
  tokens irrecoverably dead, banks re-linked by hand). Together the founder keeps
  full app access + all Plus features on both clients with NO paid subscription,
  and the teardown paths never treat the founder as churned. There is still
  no general comp/lifetime flag on `subscriptions` — don't hand-edit that table.
  ([specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md))
  **(5)+(6) coach-invite gating + white-label branding (2026-07-09):** separate
  from (1)–(4) above, which only cover consumer `/app/*` access — coach-only
  ACTIONS (not just page loads) had their own un-bypassed `coach_subscriptions`/
  `coach_profiles` checks. `enforceClientLimit` ([lib/coach/limits.ts](lib/coach/limits.ts))
  and `resolveCoachInviteCaller` ([lib/coach/access.ts](lib/coach/access.ts)) now
  bypass for the founder (same invariant, same fail-closed-on-error rule) so
  coach-invite send/list/resend work even with a cancelled `coach_subscriptions`
  row; `saveBranding` ([lib/coach/branding.ts](lib/coach/branding.ts)) and
  `POST /api/coach/brand-logo` do the same for the white-label Pro-plan gate.
  `app/(coach)/layout.tsx` already bypassed both checks at the PAGE level for
  `role='admin'` — this was a gap in the deeper action layer only. Full detail:
  [specs/coach-platform.md](specs/coach-platform.md) §Invariants.
  **(7) engagement-cron eligibility (2026-07-09; widened 2026-07-10):** all seven
  engagement producers (daily-safe-to-spend, weekly-digest, wins, weekly-score, nudge,
  monthly-report, wrapped — consumer worker) select users via the shared
  `ENGAGEMENT_ELIGIBLE_SQL` + `adminEmailBind`
  ([src/workers/cron/fanout-producer.ts](src/workers/cron/fanout-producer.ts)),
  which mirrors the three `gateForApp` entitlement sources: own active/trialing
  sub `EXISTS` OR household coverage (any member subscribed) OR an ACTIVE
  sponsored seat (no 14-day grace for sends) OR the two-signal admin. Before
  2026-07-10 only an own sub counted — household-covered partners and sponsored
  clients were entitled but got no weekly score/digests; before 2026-07-09 the
  producers' old inline `JOIN subscriptions … IN ('active','trialing')` treated
  the founder as churned (the 2026-07-06 supersede-cancel silently stopped ALL
  the founder's engagement notifications). `ADMIN_EMAIL` is therefore a var on
  the CONSUMER worker too (both env blocks in
  [wrangler.consumer.jsonc](wrangler.consumer.jsonc)); unset fails closed.
  New engagement producers MUST use the shared fragment, never a bare
  subscription join (real-SQL guard:
  `__tests__/src/workers/cron/engagement-eligibility.test.ts`).
  ([specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md) §fanout)
- **R2 storage segregation (2026-07-01).** The public `compound-files` bucket (`R2` binding —
  `assets.makeitcompound.com` serves it bucket-wide) may ONLY ever hold avatars/coach-avatars/
  brand-logos. Reports, exports, receipt attachments (`receipts/<uploaderId>/…`, 0137,
  2026-07-15 — served only via the auth-gated `GET /api/attachments/[id]`, never a public
  URL), and cold archives (audit-log, webhook_events, email_events,
  coach_access_log, session-notes, transactions) MUST write to the PRIVATE bucket
  (`R2_PRIVATE` binding, `compound-private`) via `requirePrivateR2(env)`
  ([lib/r2-private.ts](lib/r2-private.ts)), which THROWS when the binding is unbound rather
  than silently falling back to the public bucket. The audit-log archive prefers a dedicated
  `R2_AUDIT` binding (object-locked, prod-only) and falls back to `R2_PRIVATE` only when
  `R2_AUDIT` isn't bound. Reads probe private-first with a legacy public-bucket fallback
  (`r2GetPrivate`/`r2HeadPrivate`/`r2ListPrivate`) until the one-time migration of
  pre-2026-07-01 objects completes. Never add a new sensitive-artifact writer that targets the
  `R2` binding directly. ([specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md))
- **Profile-cache invalidation.** Writing a cached profile column (`role`,
  `onboarding_completed_at`, `deletion_scheduled_at`, `full_name`, `preferred_timezone`,
  `avatar_r2_key`, `household_id`) MUST call `invalidateProfileCache(env.KV_CACHE, userId)`
  (KV `profile:<userId>`, 300s). ([specs/auth-and-sessions.md](specs/auth-and-sessions.md))
- **REST/bearer MFA gate (2026-07-08).** `getApiUser` ([lib/auth/api-user.ts](lib/auth/api-user.ts))
  enforces mandatory TOTP on `/api/*` (which middleware excludes): an ENROLLED caller
  presenting an `aal1` token on a data route is blocked (returns null → the route's normal
  401), mirroring the web middleware. Factorless/`mfa_exempt` accounts pass; `aal2` is the
  zero-cost hot path; fail-OPEN on lookup error. Bearer enrollment via
  `mfa_enrolled:<userId>` KV cache (`lib/auth/mfa-enrollment-cache.ts`) — bust it
  (`invalidateMfaEnrollment`) on EVERY factor write (enroll action, recovery redemption,
  REST + web unenroll). **The WEB middleware MFA gate reads the same cache (2026-07-13):**
  its fast path resolves enrollment via `isMfaEnrolled`, never via the SDK's
  cookie-derived `session.user.factors` (client-editable = challenge bypass; also the
  per-request "insecure getSession()" log flood) — so cache-busting protects both
  surfaces. Remaining `getAuthenticatorAssuranceLevel()` UX call sites go through
  `getAssuranceLevelQuiet` (`lib/auth/server.ts`). Any new route serving a pre-challenge `aal1` caller passes
  `getApiUser({allowAal1:true})` AND is added to the frozen allowlist in
  `__tests__/security/api-mfa-gate.test.ts`. Rollout via `MFA_API_ENFORCEMENT`
  (off→log→enforce). ([specs/auth-and-sessions.md](specs/auth-and-sessions.md))
- **Category-cache invalidation.** After any category create/update/delete/archive call
  `invalidateCategoriesForUser(userId, env)` (KV `categories:<userId>:v4`,
  [lib/categories-cache.ts](lib/categories-cache.ts)).
- **Archived categories resolve, never offer (2026-06-12).** v4 cache INCLUDES archived rows
  for id→name resolution; surfaces that OFFER categories filter to active via
  `pickerCategories()`/`getActiveCategoriesForScope()` (web) or `!c.archivedAt` (mobile).
  Never build an id-lookup map from an active-only list.
- **Dashboard-aggregate cache invalidation.** 6-mo cash-flow + prior-3-mo category spend
  KV-cached (household, 6h, [lib/dashboard-agg-cache.ts](lib/dashboard-agg-cache.ts)). Any
  transaction write (incl. Plaid sync) MUST bust — folded into `invalidateRecurringCaches(userId, env)`.
  Web busts eagerly; mobile `/api/*` relies on TTL.
- **Wealth-building cache invalidation.** Saving+investing rollup KV-cached (household, 1h,
  [lib/wealth-building.ts](lib/wealth-building.ts)); busted by `invalidateRecurringCaches`
  (txn write) + `invalidateCategoriesForUser` (flow_role change) — already folded in.
- **Sponsored-seat coverage (2026-06-12).** `sponsored_seats` (core, 0100) is the THIRD
  `gateForApp` source (14-day grace). Status changes MUST call
  `invalidateGateCache(env.KV_CACHE, clientUserId)`; coach-sub changes also
  `invalidateSponsoredClientGates(coachId)`. Rows stamp `ended_at`, never deleted; only
  overage touches billing (`syncSeatOverage`). Stable `SPONSORSHIP_ERROR_CODES` — never
  rename. ([specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md) §Sponsored seats)
- **Coach-directory cache invalidation.** `/api/coaches/directory` KV-cached shared (~10min,
  [lib/coach/directory-cache.ts](lib/coach/directory-cache.ts)); call
  `invalidateCoachDirectoryCache(env)` on any directory-eligibility change.
- **AI opt-out flag.** New AI surface putting user txn/budget data in a prompt/embedding MUST
  check `isAiOptedOut` ([lib/ai/opt-out.ts](lib/ai/opt-out.ts)) and serve a deterministic
  fallback (`profiles.ai_opt_out`, 0090). ([specs/ai-features.md](specs/ai-features.md))
- **API error shape.** New `/api/*` routes return `{ error, code?, issues? }` via `apiError()`;
  shape pinned by `apiErrorResponseSchema` ([lib/api/errors.ts](lib/api/errors.ts)). Codes are
  the mobile contract — never rename. Webhooks/beacons stay bespoke.
- **Method-system error states (Gap 7).** Shared UI in `components/errors/` — plain-English,
  never a stack trace/slug. Sentry grouping per-method via `fingerprint: string[]`.
  ([specs/budget-methods.md](specs/budget-methods.md) §Error states)
- **User-facing error copy in [lib/errors/messages.ts](lib/errors/messages.ts).** Never return
  raw `err.message` or a code slug to a user — log detail, return a constant (*what happened →
  what it means → what to do*). Plaid copy stays in `USER_MESSAGES` (`lib/plaid.ts`).
  **Enforced by `__tests__/lib/errors/no-raw-error-copy.test.ts`** (2026-08-04): it fails if any
  `"use client"` file passes `err.message` / `String(err)` into `setError`/`toast.error`/siblings,
  AND if any `"use server"` file returns `error: <caught>.message` (the leak can be created
  server-side and only rendered later — that's how the auth one survived). Read `error.message`
  into a local first when parsing it; the tripwire has no exemption list by design.
  **Auth rate limits (2026-08-04):** Supabase's own text was returned verbatim — "For security
  purposes, you can only request this after 41 seconds" (their voice) or a bare
  "email rate limit exceeded" (jargon, no guidance, advertises that the cap is on our mail
  sending). The wait was already parsed into a `retryAfterSec` field NOTHING rendered. Now
  `parseRetryAfterSeconds` ([lib/auth/rate-limit.ts](lib/auth/rate-limit.ts), with
  `isSupabaseRateLimitError` replacing three copies of the same sniff) feeds
  `authRateLimitMessage` ([lib/errors/messages.ts](lib/errors/messages.ts)) — our copy, their
  precision, `AUTH_ERRORS.tooManySends` when they give none.
  The pattern it caught: `throw new Error(data.error ?? "…")` then `catch (e) =>
  setError(e.message)` — the curated fallback only applies when the throw ISN'T an Error, which a
  fetch failure always is, so users saw "Failed to fetch" (and, post-deploy, Next's
  `Server Action "…" was not found on the server.`) in the billing cancel flows. Handle the API's
  own curated `data.error` inline; reserve the `catch` for constants (`GENERIC_ERRORS.unreachable`).
- **Every client Server-Action call needs a `catch` (2026-08-04).** A THROWN action never reaches
  the `if (res.error)` branch, so anything that branch would have undone stays undone: optimistic
  rows sit there looking saved, `setBusy(false)` never runs and the button spins forever,
  `router.refresh()` never re-syncs an optimistic wipe. Every call site now catches, and the catch
  does three things — `logClientError` (a caught error is invisible to Sentry otherwise), the same
  rollback its `!res.ok` branch does, and `toastActionError(err, copy)`. Genuinely fire-and-forget
  calls (`void action()`) take an explicit `.catch(logClientError)` rather than floating. Guard
  rails only; the recovery itself is per-surface — see the shapes in
  [docs/architecture/05-web-app.md](docs/architecture/05-web-app.md) §2.
- **Server-Action deploy skew (2026-08-03).** A browser tab loaded BEFORE a deploy keeps the
  old build's Server Action ids; after the worker is replaced those ids 404
  (`x-nextjs-action-not-found` → Next warns `Failed to find Server Action "<id>"` → the client
  promise rejects with `UnrecognizedActionError`). **Retrying can never succeed — only a reload
  can**, so a client `catch` that toasts "please try again" is wrong advice and reads as a
  broken feature (the 2026-08-03 `/app/subscriptions` dismissal report: prod deployed 13:20 UTC,
  the stale tab's clicks failed at 13:25/13:26 with no server-side trace but that Next warning).
  Three layers, one per place a rejected action can land
  ([lib/errors/stale-deployment.ts](lib/errors/stale-deployment.ts)): **(1)** every client `catch`
  around a Server Action goes through `toastActionError(err, fallbackCopy)` — persistent toast +
  Reload button on skew, the surface's own copy otherwise; it RETURNS the copy shown, so a surface
  that also renders inline text uses `setServerError(toastActionError(e, msg))` rather than
  contradicting the toast. `isStaleDeploymentError(err)` for non-toast recovery (e.g.
  `ProactiveHint`'s rollback). **(2)** un-`catch`ed calls escape to the route boundary, so every
  portal `error.tsx` short-circuits skew to `components/errors/StaleDeploymentFallback` — their
  "Try Again" calls `reset()`, which re-runs the same dead id. **(3)**
  `components/portal/StaleDeploymentWatcher` (mounted in the `(app)`/`(coach)`/`(admin)` layouts)
  catches the leftover unhandled rejections. Never auto-reload (other surfaces hold unsaved
  input). `isStaleDeploymentError` runs inside `catch` blocks, so it must degrade to `false`,
  never throw — it name-checks first and only then calls Next's `instanceof` predicate, guarded
  by `typeof`. Web-only — mobile calls `/api/*` and has no action ids, so this needs no REST
  mirror. Guard: `__tests__/lib/errors/stale-deployment.test.ts`.
- **Email provider split (2026-07-07).** Cloudflare Email Sending (`EMAIL_SEND` binding on both
  workers; wrapper [lib/email/cloudflare-send.ts](lib/email/cloudflare-send.ts)) carries ONLY the
  consumer queue's five deferrable digest types (`MARKETING_TYPES` — KV-idempotent, since the
  binding has no server-side Idempotency-Key) and admin-only alert mail
  (`trackedSend({via:"cloudflare"})`, `sendAdminAlert`, audit-integrity — free/quota-exempt to the
  verified admin address). Every Cloudflare call site falls back to Resend on failure — delivery
  never regresses. Everything else stays on Resend: user-facing transactional mail, Supabase auth
  mail (Supabase's SMTP, not our code), the marketing audience (Contacts/Topics/broadcasts — no CF
  equivalent), and attachments (CF caps at 5 MiB). Cloudflare sends do NOT bump
  `email_send_counters` (that counter = Resend plan usage) and skip the Resend plan-limit gate;
  don't widen `via:"cloudflare"` to user-facing mail without revisiting the split. **Bounce
  suppression:** the Resend webhook KV-marks permanent bounces (90d) / complaints (365d)
  ([lib/email/bounce-suppression.ts](lib/email/bounce-suppression.ts)); `sendQueuedEmail` skips
  digest types to marked addresses on both providers (fails open; transactional exempt).
  **Health tripwires:** the cost-alert cron watches the CF path via atomic D1 counters
  (`ops_counters` rows `email_cf_sent:<month>` 80%-of-3k warning; `email_cf_failed:<day>` ≥10/2d =
  split broken, everything silently on the Resend fallback — moved from racy KV get-then-put
  2026-07-10, [lib/ops-counters.ts](lib/ops-counters.ts); reads sum the legacy KV keys until
  2026-08). **Counter source of truth (2026-07-08):** when
  `RESEND_WEBHOOK_SECRET` is set, the Resend webhook is the sole bumper of `email_send_counters` —
  the consumer's `bumpEmailCounter` defers to it exactly like the main worker's `trackEmailSend`
  (the secret must be provisioned on the CONSUMER worker too, or consumer sends double-count and
  trip the 0.95 plan-limit stop early). **Queue send idempotency is provider-agnostic
  (2026-07-08):** one KV marker `email_sent:<idem>` (48h) is checked before EITHER provider send
  and written after either succeeds (legacy `email_sent_cf:` still read during the deploy window),
  so a lost queue ack can't double-send via the CF→Resend fallback.
  ([specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md) §Email provider split +
  [specs/notifications-and-realtime.md](specs/notifications-and-realtime.md) §Email)
- **Product analytics via `track()`.** New actions get a `CompoundEvent` + `track()` at the
  shared seam; never await, never PII, blob1–blob4 position-frozen (append new, planTier=blob5).
  Method-aware dotted events (`onboarding.method_selected`) go through `trackEvent()`
  ([lib/analytics/events.ts](lib/analytics/events.ts), Zod-validated), never `track()` directly.
- **`category.kind` vs `flow_role`.** `kind` is the cash-flow axis every aggregate keys off
  (`transferExclusionClause`); `flow_role` is an orthogonal reporting tag no aggregate reads.
  Saving/investing categories MUST be `kind='transfer'` (+ optional `flow_role`); `flow_role`
  without `kind='transfer'` double-counts as spending (0060 bug).
  ([specs/transactions-and-categorization.md](specs/transactions-and-categorization.md))
- **Sync categorization precedence: `system → rule → PFC → AI`, one gated exception
  (2026-08-18).** `detectSystemCategory` runs before the rule pass and its matches are REMOVED
  from it (`afterSystem`/`afterSystemRound2` in [lib/plaid/sync.ts](lib/plaid/sync.ts)), so a
  user rule was never *evaluated* for a row Plaid tagged `TRANSFER_IN`/`TRANSFER_OUT` — a
  "Fidelity → Investment Transfer" rule was ignored when Plaid supplied the PFC and honoured when
  it didn't, putting the same merchant in different categories per invisible Plaid metadata.
  A user rule may now override a system hit **ONLY when the rule's target is also
  `kind='transfer'`** (`canRuleOverrideSystemCategory`) — refining generic "Account transfer" into
  the user's own Savings/Investment Transfer, where every cash-flow aggregate behaves identically.
  **Never widen this to arbitrary categories:** the detector's precedence is what guarantees a
  detected transfer is excluded from spending, so a rule pointing a `TRANSFER_OUT` row at a
  spending category would make real transfers count as spending (migration-0060 class of bug).
  An unresolvable rule target (renamed/archived category) fails CLOSED. Overridden rows move from
  `systemHits` to `ruleHits`, so `category_source` reads `'rule'` and the Vectorize embedding gets
  the refined category; they still skip Enrich + AI (cost), matching on raw-payload entity ids +
  pattern passes. Guard: `__tests__/lib/plaid/system-rule-override.test.ts`.
  ([specs/transactions-and-categorization.md](specs/transactions-and-categorization.md))
- **"Money saved" is direction-aware (2026-08-18).** Every wealth-building sum goes through
  `sumEarmarkedContributions` ([lib/savings/earmarked.ts](lib/savings/earmarked.ts)) — the SOLE
  implementation, called by BOTH `resolveGrossSavings` ([lib/savings/rate.ts](lib/savings/rate.ts))
  and `getWealthBuildingTotals` ([lib/wealth-building.ts](lib/wealth-building.ts)); never
  re-implement it at a call site. `amount_cents > 0` is necessary (it stops a fully-connected
  transfer netting itself to $0) but NOT sufficient: positive = "money left SOME account", so a
  **WITHDRAWAL out of a linked savings/investment account is positive too** and, tagged with the
  same saving category, was credited as saving — prod 2026-08-18, $5,500 withdrawn read as $5,500
  saved and inflated a household's gross rate 21% → 28%. The DESTINATION decides, never the source:
  a leg out of a wealth account counts only when its counterpart lands in another wealth account
  (savings → brokerage is real investing), resolved via a `confirmed` `transfer_pairs` row else an
  opposing leg (exact negative amount, ±3 days, different account — pairing only began 2026-05-26,
  so the fallback covers history); no counterpart found → counted (fails to the prior behaviour).
  **Do NOT "fix" this by excluding savings/investment accounts** — tried and reverted, it deletes
  real funding legs that merely ORIGINATE in a wealth account. Withdrawals are DROPPED, not NETTED
  (this measures money moved toward savings, not balance change). Income direct-deposited into a
  wealth account (a paycheck split) IS saved and is credited via `includeIncomeDeposits` — a
  `kind='transfer'` category on such an INFLOW is a data defect that deletes the money from BOTH
  sides (excluded from income, and negative so it fails the earmarked filter). Guard:
  `__tests__/lib/savings/rate-earmarked-outflow.test.ts` pins all three bugs.
  **Pre-tax is added PRORATED, never raw (2026-08-20).** 401k/match/HSA are declared MONTHLY and
  never appear as transactions, so the transfer rollup structurally can't see them (a payroll-only
  saver read $0 on the dashboard card). `proratePretaxForWindow`
  ([lib/wealth-building.ts](lib/wealth-building.ts)) scales them onto the card's month-TO-DATE
  window first — a raw add overstates every day but the last of the month, the same basis mismatch
  `savingsRateBasis` exists to prevent; same convention as the health score's `prorateMonthlyCents`,
  so card and score agree. Employer match stays a SEPARATE field + UI row (counts toward the future,
  is not the user's own saving). REST `totalCents` stays TRANSFERS-ONLY (older mobile builds read it
  as the headline + auto-hide on `<= 0`); `pretaxOwnCents`/`pretaxMatchCents`/`combinedCents` are
  optional additions. Guard: `__tests__/lib/wealth-building-pretax.test.ts`.
  ([specs/transactions-and-categorization.md](specs/transactions-and-categorization.md))
- **Budget methods are first-class (full detail: [specs/budget-methods.md](specs/budget-methods.md)).**
  Never assume three-bucket. Method-specific fields go in the `method_data` JSON column on
  `budget_setup`; queryable shared concepts (sinking funds, fixed bills, zero-based categories)
  get their own tables. Client copy is methodology-neutral; the trademarked "Plan Ahead Method"
  NEVER appears in client UI/email (coach outreach only). Key invariants:
  - **Resolve method** only via `resolveClientBudgetMethod`
    ([lib/budget-methods/resolve.ts](lib/budget-methods/resolve.ts)) — never read
    `budget_setup.budget_method` raw (considers coach overrides).
  - **Resolve income** only via the read-time overlay ([lib/budget-methods/income.ts](lib/budget-methods/income.ts)):
    profile take-home (household-summed) wins over `budget_setup.monthly_income_cents`;
    `BudgetSetupRow.monthlyIncomeCents` is always EFFECTIVE, `incomeSource` says which won.
    `incomeSource==='profile'` → income editors read-only (409 `income_synced`). Never read the
    raw column or write an overlaid value back.
  - **Pages frame** via `getMethodPageContext`/`framedMethod`
    ([lib/budget-methods/page-context.ts](lib/budget-methods/page-context.ts)) — completed setups
    only, best-effort (failure → generic page). New framing wire fields always `.optional()`.
  - **Household shares ONE budget (Gap 2).** Resolve viewer via `getBudgetView`/`getBudgetOwnerId`
    ([lib/budget-methods/household.ts](lib/budget-methods/household.ts)) BEFORE reading setup;
    partner view = read+categorize; method-defining writes owner-only via `requireBudgetOwner`
    (403 `owner_only`). Coaches see one card per household. **Method SPEND is HOUSEHOLD-scoped
    (2026-06-28):** buckets/rules/setup are the owner's, but spend sums BOTH spouses
    (`compute*SpendForUsers(scope.userIds)` + a `merge*` helper) so the method dashboards reconcile
    with the household hero. A mapping ROW is stamped under the TRANSACTION owner's user_id (NOT the
    owner's) — the lazy mappers + rule/link helpers take a `writerId`/`txnOwnerId` (read rules under
    owner, ledger under txn owner); manual writes resolve it via `resolveHouseholdTxnOwner`. Goal/debt
    auto-apply stays owner-scoped (v1). Full detail + invariants: [specs/budget-methods.md](specs/budget-methods.md) §Method SPEND.
  - **Coach default method change does NOT cascade** — only new invites/signups inherit.
  - Method dashboards in `components/dashboard/[method]/`; Workers AI prompts versioned per method
    (one file, never a branching mega-prompt).
  - **AI mapping confidence 0.7** (custom: 0.8 when the bucket has no examples); below → stays
    uncategorized; at/above → `source='ai'`; manual always wins.
  - **Manual mapping learns a `method_mapping_rules` merchant rule** (0097, last-write-wins,
    current-month back-apply), replayed `source='rule'` before the AI batch (runs even AI-opted-out);
    soft-deleted target falls through to AI, never auto-healed.
  - **"Everything-store" merchants** (Amazon/eBay/Etsy/Walmart/Target,
    [lib/merchants/variable-spend.ts](lib/merchants/variable-spend.ts)) never auto-map (0105) and
    teach nothing; per-user override via `merchant_automap_overrides`
    ([lib/budget-methods/merchant-automap.ts](lib/budget-methods/merchant-automap.ts)). The
    ledger-category learner refuses a blanket `category_rule` for the DEFAULT list only.
  - **Category links** (`method_category_links`, 0098) — explicit category→bucket, never silently
    learned; replays after merchant rules, before AI; current-month unmapped-only back-apply.
  - **AI summaries** in `lib/ai/summaries/[method]/` (4 generators, register in `router.ts`); call
    the public API only, never a method folder. Output shapes method-agnostic. Percentages stored as
    ints (50/30/20 sums to exactly 100, `percentages_invalid`); $ derived from % at read time
    (`fiftyThirtyTwentyTargetCents`, never cached). AI-summary UI shows the method badge.
  - **Custom method:** clients run on `template_snapshot` (coach edits don't cascade — EXCEPT the
    color ramp, read live); buckets archived not deleted once used (409 `buckets_in_use` →
    `acknowledge_removals:true`); snapshot divergence surfaced not auto-healed (`staleBucketCount`;
    409 `stale_buckets` → `force:true`); prompts fully dynamic per client; availability gates on the
    coach's active template.
  - **Active setup = `archived_at IS NULL AND cancelled_at IS NULL`** (0092); one current row via
    partial unique index on `archived_at IS NULL` (slot writes filter `archived_at` alone).
  - **Method changes archive, never delete** (`archived_reason`
    method_change|coach_reset|user_request|abandoned); raw-data tables untouched
    ([lib/budget-methods/method-change.ts](lib/budget-methods/method-change.ts)). **Fresh re-onboard
    RECONCILES BY NAME** ([structure-reconcile.ts](lib/budget-methods/structure-reconcile.ts)) so
    same-named buckets reuse ids and mappings/rules/links stay bound — never blind delete+re-insert
    (orphans learned rules → AI mis-guess; the 2026-06-22 incident). `fifty_thirty_twenty` + `custom`
    immune by construction. Restore = un-archive (only completed `method_change`, <12mo else
    `setup_expired`; `coach_reset` → `not_restorable`). `budget_method_history` append-only.
    Gap-period txns flagged (`gap_review_from/to`), never auto-remapped.
  - **Savings-target BASIS — `take_home` (default) vs `gross` (2026-08-20).** A target that is a
    % of TAKE-HOME cannot count 401(k)/HSA (that money isn't in take-home) — crediting it anyway is
    the `savingsRateBasis` mismatch AND silently RAISES the spending allowance. The coherent fix is
    to move the BASIS: `savings_target_basis:'gross'` on PYF `method_data` puts the % on declared
    gross pay, counts the employee's own deferrals toward it, and subtracts only the REMAINDER from
    take-home (`availableToSpendCents`, [lib/budget-methods/savings-basis.ts](lib/budget-methods/savings-basis.ts)).
    **Employer match is excluded from BOTH sides** (own saving ÷ own pay); the `/app/analytics`
    Real Savings Rate card is the one that counts match, against a matching "gross pay + match"
    denominator — don't unify them. Default is `take_home` and the zod default is load-bearing: an
    existing row has no basis key, and any other default restates every current user's target.
    `gross` requested with no declared gross FALLS BACK to take-home and reports `grossMissing`
    (409 `gross_income_missing` on write) — never a target of "25% of nothing" resolving to $0.
    A `fixed_amount` target is basis-free (it's a share of nothing) and always stores `take_home`.
    **ONLY PYF may use `gross`.** Methods that PARTITION SPENDING cannot: 50/30/20's percentages
    must total exactly 100 of ONE income figure (`percentages_invalid`), and on gross the
    needs+wants share alone can exceed take-home — an unbalanceable budget; zero-based and envelope
    likewise can't allocate the taxes/deferrals that never reach the account. Those methods stay on
    take-home and credit pre-tax to their savings PROGRESS, never their targets. The basis lives in
    the read-time overlay (`applyProfileTakeHome`), so a caller that skips the basis context gets
    the take-home meaning — pass it wherever a gross target must resolve. Guard:
    `__tests__/lib/budget-methods/savings-basis.test.ts` (pins the rejected mixed basis too).
  - **PYF:** no transaction categories (Vectorize `bucketOrCategory: null`); per-category surfaces
    must method-gate PYF out (anomaly detector skips it). Available-to-spend is always
    `income − savings_target_cents` (nothing else subtracted); derived values recomputed every save.
    **Savings-transfer detection (rewritten 2026-08-18)** sums the WHOLE month, not one txn in the
    first 5 days — the old shape assumed a monthly lump sum and silently reported `not_detected`
    for biweekly, split, and direct-deposit savers. Two paths: inflows into a wealth account
    (category-free — PYF assigns no categories; catches paycheck splits) + checking outflows with a
    saving/investing `flow_role` whose destination isn't connected (catches unconnected brokerages).
    Dedup via CONFIRMED `transfer_pairs` ONLY — an amount+date heuristic collapses two different
    same-amount transfers days apart (a real pattern). Four states now: `detected`/`partial`/
    `not_detected`/`untrackable`, with `savedCents` present in EVERY state so UI shows
    "$1,083 of $1,531", never a bare boolean. **Pre-tax 401k/HSA is EXCLUDED** — the target is a %
    of take-home, so crediting pre-tax against it is the `savingsRateBasis` mismatch; move the
    target BASIS to gross instead of widening the numerator. Copy stays best-effort and never
    accuses ("not yet recorded", never "missed"); `partial` is facts-only. Guard:
    `__tests__/lib/budget-methods/pyf-transfer-detection.test.ts`. On-ramp: 60-day upgrade prompt +
    `pyf.method_upgraded` event — don't remove without discussion.
  - **Envelope:** negative carry rolls forward (no floor); `carry_out` never stored (always
    `funded + carry_in − netSpend`); month roll is lazy (`ensureEnvelopeMonth`, no cron, `carry_in`
    never recomputed); envelopes soft-deleted post-setup (409 `already_complete`). Adding a method to
    `BUDGET_METHODS` needs a CHECK-rebuild migration (0095).
  - **Post-setup target edits** inline on `/app/budget` (owner-only; home renders read-only).
    Zero-based categories soft-deleted (0094, reads filter `deleted_at IS NULL`); "move money" not
    built — build `zero_based_monthly_allocations`, never overwrite the standing budget; post-setup
    unbalanced budgets allowed (advisory only).
  - **No new feature flags** for budget methods (Sprint-5 KV kill-switches removed) — use
    `coach_settings.allow_client_choice` / `coach_connections.budget_method`.
  - **Cancellation stamps, never deletes** (`applyCancellationLifecycle`
    [lib/billing/cancellation-lifecycle.ts](lib/billing/cancellation-lifecycle.ts):
    `cancelled_at`, method → `profiles.last_active_method`, coach soft-paused, emails). Reactivation
    restores <12mo (clears `cancelled_at`, bumps `reactivated_at`); gated cancelled users →
    `/app/reactivate`; winback emails cron-driven (day 1/7/30, never from the webhook).
    ([specs/subscriptions-and-billing.md](specs/subscriptions-and-billing.md))
- **Engagement & Progress (2026-07-09).** Day-level activity writes ride
  `refreshSessionActivity` ONLY (`user_activity_days`, migration 0128 — never add a
  bespoke writer); badges (`user_achievements`, 0129) grant claim-first + SILENT via
  `grantAchievements`, and any grant outside `computeProgressForUser` must call
  `invalidateProgressCache`. Streaks are tolerance-banded (no-data pauses, never
  breaks; grants key off the BEST run — a badge is never un-earned). No app-open
  streaks, no leaderboards, no variable rewards — outcome-aligned mechanics only.
  The three high-frequency push producers (daily-safe-to-spend, weekly-digest, wins)
  enqueue with per-user `sendWindowDelaySeconds` (09:00–20:59 local shaping; NOT a
  quiet-hours gate). Deterministic notification dedupe ids MUST hash in the target
  user id — notifications.id is a global PK (the 2026-07-09 net-worth rung fix).
  **Health score: one per household (2026-07-10).** Display surfaces resolve scores
  ONLY via `getHouseholdScoreHistory` ([lib/health-score-read.ts](lib/health-score-read.ts))
  — household-deduped one row/week, viewer's own row wins — never a raw
  `budget_health_scores` query (user-scoped vs household-scoped reads showed two
  different numbers, dashboard 47 vs Progress 79); `scoreOneUser` scopes its
  transfer/reward exclusion household-wide (`cashflowExclusionClauseForUsers`) and
  busts every member's Progress cache after writing. **Basis + explanation +
  informational narrative (2026-07-13):** money factors grade the MONTH'S PACE
  (`scoreWindowFor` — month-to-date, previous full month on early-month
  Mondays; monthly figures prorated via `prorateMonthlyCents`, never /4 weekly,
  which whiplashed 30+ pts on bill-cluster weeks); every new row persists its
  `ScoreExplanation` (real dollars, top categories AND top-5 purchases) inside
  the `components` JSON — readers parse via `parseStoredComponents`, treat it
  as nullable, and never render a bare sub-score when an explanation is
  stored. Narratives are INFORMATIONAL ONLY and FACTS-GROUNDED ONLY — no
  advice/nudges/hype (`NARRATIVE_REJECT` guard → deterministic fallback; the
  "score 47, narrative says you crushed it" incident), NO model call at all
  for a row without a persisted explanation (a facts-free prompt invented
  dollar figures), and `scoreOneUser` NULLs a persisted narrative when a
  re-run changes the score.
  ([specs/engagement-and-progress.md](specs/engagement-and-progress.md) +
  [specs/budgets-goals-debts.md](specs/budgets-goals-debts.md) §Budget health score)
- **Budget-threshold alerts must match the budget page's envelope math**
  (`amount_cents + rollover_cents`, same exclusions + refund-netting;
  [lib/budget/threshold-alerts.ts](lib/budget/threshold-alerts.ts) from `incrementalSync` vs
  [app/(app)/app/budget/page.tsx](app/(app)/app/budget/page.tsx)). Every budget-JUDGMENT spend
  aggregation uses `budgetSpendExclusionClause` ([lib/categories/system.ts](lib/categories/system.ts))
  — transfers + one-off `excluded_from_rate` — never bare `transferExclusionClause`
  (charts/analytics keep counting one-offs). **Envelope exception (2026-06-16):** mapped txns count
  regardless of kind/one-off; the exclusion governs only the unmapped review queue. **PYF exception:**
  one available-to-spend pace alert per tier/month instead (dedup `budget-<tier>-pyf-<YYYY-MM>`).
  Gating + warning % in `notification_preferences`; dedup `budget-<tier>-<categoryId>-<YYYY-MM>`.
  ([specs/transactions-and-categorization.md](specs/transactions-and-categorization.md) +
  [specs/budget-methods.md](specs/budget-methods.md) §Envelope)
- **`audit_log` is append-only — never delete or edit interior rows.** Hash-chained; a break is a
  SEV-1 tamper signal. The deletion flow RETAINS `audit_log` (not erased per-user); never hand-`DELETE`,
  never recompute hashes to "fix" a chain (launders evidence). Compelled erasure registers the exact
  (orphanId, deletedParentHash) pair in [lib/audit-known-breaks.ts](lib/audit-known-breaks.ts)
  (forgiven for the missing-parent case ONLY). ([specs/security.md](specs/security.md) +
  [specs/data-lifecycle-and-retention.md](specs/data-lifecycle-and-retention.md))
- **Web ↔ Mobile parity.** See the top-of-file rule — every web change is mirrored
  to the mobile REST surface + app, or explicitly deferred with a note.
- **Docs & specs never lag code.** See Development Guidelines below.

**Known issues:**
- **OpenNext root-path cache interception needs a postinstall patch (2026-08-01).**
  `enableCacheInterception: true` ([open-next.config.ts](open-next.config.ts))
  serves cached ISR/SSG pages straight from R2 without invoking the Next server.
  It works for every route EXCEPT the bare `/`: upstream `@opennextjs/aws`
  strips the trailing slash (`"/"` → `""`) then defaults with `??`, which never
  substitutes for an empty string, so the HOMEPAGE alone would never be
  intercepted. [scripts/patch-opennext.mjs](scripts/patch-opennext.mjs) (wired
  as `postinstall` in package.json) rewrites the two `??` to `||`; it is
  idempotent and never fails an install. **An install run with
  `--ignore-scripts` silently loses this** — the site stays correct and just
  gets slower, which is why
  `__tests__/build/opennext-root-interception.test.ts` fails CI if the patch
  stops applying. Still unfixed upstream in 4.1.0 (checked 2026-08-01) — delete
  the script once it lands there, keep the test. NOT done via `patch-package`:
  this tree can't resolve a new install (`@sanity/table` peer-conflicts with
  `sanity@6`), so plain `npm install -D <pkg>` fails and would need
  `--legacy-peer-deps` plus a lockfile churn.
- **Next.js 16.2.6 `isAbsoluteUrl` browser hydration.** Every page load emits
  `TypeError: (0 , _utils.isAbsoluteUrl) is not a function` from
  `next/dist/client/app-dir/link.js` in the browser bundle — a CJS lazy-getter
  init race against the first `<Link>` render (likely a webpack circular dep).
  Server-side the export resolves fine. In dev this triggers React's
  "unrecoverable error" full-reload path, which can prevent client `onSubmit`
  handlers (login/signup) from attaching after hydration. Workaround: test auth
  flows in a production build (`npm run preview`) where the bundle differs; watch
  the Next changelog for a patch-level fix before relying on dev auth behavior.
  **Sentry cost note (2026-06-24; pattern widened 2026-07-15):** this error is
  filtered via `ignoreErrors` in `lib/sentry-config.ts`
  (`/isAbsoluteUrl\)? is not a function/` — the `\)?` matters: the browser
  message contains `isAbsoluteUrl) is not a function`, so the original
  paren-less pattern never matched it) so the per-page-load browser throw
  can't flood the Sentry event quota. The same pattern also gates the
  marketing-page Sentry LAZY-LOAD (`instrumentation-client.ts` pre-filters
  errors before fetching the ~170 KB-gzip SDK chunk — without the match this
  throw would pull the chunk on every marketing view). Remove the filter once
  the underlying Next bug is patched.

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
PLAID_RECURRING_ENABLED=            # "true" enables the Recurring Transactions stream product (~$0.15/connected account/mo, ON TOP of transactions). The SINGLE choke point is syncRecurringStreams (lib/plaid/recurring.ts) — every caller (initial-link queue, RECURRING_* webhook, onboarding workflow, manual /api/plaid/recurring/sync) routes through it, so the flag covers them all. DOUBLE-GATED by Compound Plus (2026-07-10, mirroring PLAID_INVESTMENTS_ENABLED): syncRecurringStreams ALSO no-ops for a non-Plus owner even when the flag is on, and the bills read path skips stored-stream enrichment for non-Plus households (a downgrade's stale streams never surface as authoritative dates) — so the $0.15/account/mo only accrues for Plus subscribers. PROD=true (for Plus, the streams enrich bill detection: early new-subscription detection, exact next-charge dates/amounts, cross-bank patterns, "looks cancelled" signals), dev=false (sandbox). Base tier uses the heuristic detector in lib/recurring.ts (pattern-based, production-grade — previously the fallback for everyone). CAVEAT: the tier gate stops NEW product initializations; Items where recurring was already initialized may keep billing at Plaid until the Item is removed/detached — the cost-alerts product-ratchet detector lists these; ask Plaid support to detach the product. NOTE: prior to 2026-06-24 the env gate was documented but never actually CHECKED, so the product billed unconditionally with no off-switch; the gate is now real, so this is the kill switch if per-account cost grows — flip BOTH workers' values together.
PLAID_MAX_HOUSEHOLD_ACCOUNTS=       # Hard cap on connected accounts per HOUSEHOLD, enforced at /api/plaid/exchange (403, stable code `account_cap_reached`). Default 20 (set 2026-06 when recurring billed on EVERY account: ~$0.45–0.49/account/mo × 20 ≈ the ~$8.99 net of one $9.99/mo Base sub — cap AT breakeven. Since the 2026-07-10 Plus-gating of recurring, a Base account costs ~$0.30/mo → 20 × $0.30 = $6.00 vs $8.99 net, so the cap now leaves real margin headroom; Plus at ~$0.45–0.63/account still clears its ~$15.64 net). A household shares ONE sub but bills per connected account, so this is an abuse/runaway backstop — worst case ~break-even, never a loss. The durable fix for large legit households is per-seat household pricing (not built yet). The cost-alert cron EMAILS at >20/household (early warning) and on negative margin (checkHouseholdMargin); this is the hard stop. Related: `/api/plaid/exchange` also soft-blocks a link that FULLY duplicates a household member's existing account (same institution + mask, non-disconnected) with `409 household_duplicate` + a "Connect anyway" (`confirmDuplicate:true`) override — stops redundant Plaid cost AND transaction double-counting; pre-existing dupes surfaced by `detectHouseholdDuplicateAccounts` (cost-alerts cron → `plaid_orphaned_items` `household_duplicate`), never auto-revoked. Detail: specs/plaid-integration.md.
PLAID_DORMANT_PRUNE_ENABLED=        # Consumer worker. Weekly dormant-account sweep (src/workers/cron/dormant-accounts.ts) targets connections stuck in `needs_reauth` >90d on ACTIVE subs — billed but yielding no fresh data. DETECT-ONLY by default (surfaces to /admin/orphaned-items as status `dormant_reauth`, no email/no disconnect). Set "true" to ALSO send the user a one-time reconnect-warning email (14d grace) before admin-confirmed revoke. Distinct from the entitlement reaper (churned users) + stale-items (inactive users). Default off.
NET_REVENUE_PER_SUB_USD=            # Consumer worker (optional). Net monthly revenue per BASE consumer sub after processor fees, used as the margin denominator by cost-alerts.ts checkHouseholdMargin (estimated Plaid $/household ÷ this → flags margin-negative households). Default 8.99 (= $9.99 × 0.95 − $0.50 Paddle MoR fee; recalibrated 2026-07-10 — the old 10.90 default was stale from the $12 era and let margin-negative households pass unflagged). Now ALSO set explicitly in wrangler.consumer.jsonc (both envs); the margin check is tier-aware (Plus households use the Plus net, ~$15.64 — a code constant in the shared cost model lib/plaid/cost-model.ts, NOT env-overridable; this var overrides the BASE net only). lib/plaid/cost-model.ts is the single source of truth for all Plaid unit economics (rates, Plus-only adders, Paddle fees) — re-derive there on any repricing.

# Encryption
DATA_ENCRYPTION_KEY=                # AES-256 key (64 hex chars) — generate with: openssl rand -hex 32. Code reads DATA_ENCRYPTION_KEY (see lib/encryption.ts); optional DATA_ENCRYPTION_KEY_V<N> + ENCRYPTION_KEY_VERSION support key rotation.

# Sanity
NEXT_PUBLIC_SANITY_PROJECT_ID=      # MUST also be in the committed .env.build.{prod,dev} files, not just wrangler.jsonc — NEXT_PUBLIC_* inlines at BUILD time (same rule as PADDLE_CLIENT_TOKEN). Runtime-only meant the blog/thank-you data guards compiled to `undefined` and /blog ISR-baked EMPTY on every deploy (2026-07-10 incident). Guarded by __tests__/build-env.test.ts.
NEXT_PUBLIC_SANITY_DATASET=         # Same .env.build mirror rule as the project id.
SANITY_API_TOKEN=
SANITY_WEBHOOK_SECRET=              # Shared secret for /api/webhooks/sanity (header x-sanity-webhook-secret; set the same value in the sanity.io/manage webhook config — filter/projection in the route's doc comment). Powers on-demand ISR revalidation of /blog + /thank-you + sitemap on publish (seconds instead of the ≤1h ISR window; needs the OpenNext doShardedTagCache — see open-next.config.ts) AND Vectorize auto-indexing. Unset = route 404s everything (both features dormant; time-based ISR still refreshes content within ≤1h). Main worker only. `openssl rand -hex 32`. Set on prod+dev 2026-07-14.

# App
NEXT_PUBLIC_SITE_URL=               # Origin URL (lib/constants.ts). Defaults to https://makeitcompound.com.
ADMIN_ALERT_EMAIL=
HEALTH_CHECK_SECRET=                # Random 32+ char token — uptime monitor and CI send this as x-health-token. Generate with: openssl rand -hex 32. Must also be set as a GitHub Actions repository secret of the same name.
JOBS_TRIGGER_SECRET=                # Bearer token for /api/jobs/reconcile + /api/jobs/process. Set as a wrangler secret on BOTH the main worker and the consumer worker (consumer uses it to call the main worker's reconcile route via MAIN_APP service binding). `openssl rand -hex 32`.
MAINTENANCE_BYPASS_TOKEN=           # Token to bypass maintenance mode via ?mic-bypass=<token>. Sets a 24h HttpOnly cookie. `openssl rand -hex 32`.
ADMIN_EMAIL=                        # Email of the single platform admin. /admin/* AND the /coach/* admin-bypass are gated by this AND role='admin' (isPlatformAdmin, lib/auth/require-admin.ts). FAILS CLOSED everywhere since 2026-07-01 (LIFE-4/AUTH-1): unset/typo'd = no /admin access and no coach admin-bypass for ANY role='admin' row (previously an unset value widened the gate to role-only). Hard-required in production by schemas/env.ts's superRefine — see the Rules bullet below.
ALLOW_DEV_OUTBOUND=                  # Escape hatch to re-enable outbound email + native push on a DEPLOYED non-prod (dev) worker. Default OFF: suppressOutboundMessaging() (lib/prod-guard.ts) suppresses ALL transactional/marketing email (trackedSend on the main worker + the consumer's sendQueuedEmail Resend call), the consumer's direct-fetch coach pre-session-brief sender (sendBriefEmail — guarded explicitly since 2026-07-01, NOTIF-1; it was bypassing the guard entirely and emailing real coaches real client data from a deployed dev worker; since 2026-07-10 it runs in the FANOUT consumer as the coach_session_brief handler, src/workers/cron/meeting-cadence.ts, guard unchanged), AND FCM push (dispatchPushIfTokens, both workers) AND Web Push (fanoutWebPush / maybeWebPush — guarded since 2026-07-01; it was the push twin of the NOTIF-1 email bypass) whenever ENVIRONMENT is set and ≠ production — so only prod ever reaches real inboxes/devices. Set "true" on the dev worker to test a send end-to-end. Does NOT affect Supabase magic-link/OTP auth mail (sent by Supabase, not trackedSend) — dev sign-in always works. Jest/local (ENVIRONMENT unset) and prod are unaffected. The two admin-only alert senders (src/workers/cron/alert-email.ts, audit-integrity.ts) are a deliberate, documented exemption — they always email ADMIN_ALERT_EMAIL (an internal operator) regardless of environment — EXCEPT cost alerts (narrowed 2026-08-01): cost-alerts.ts's sendAlertEmail checks suppressOutboundMessaging before sendAdminAlert, since dev cost numbers are sandbox noise; heartbeat/daily/audit-integrity admin mail keeps the exemption, and this escape hatch re-enables dev cost mail too.
SIGNUPS_ENABLED=                    # Gate for self-serve account creation (consumer signup + coach application). "true"/"1"/"yes" = open; any other explicit value = closed. UNSET = open everywhere EXCEPT production (keyed off ENVIRONMENT, like the env schema) so dev/CI/jest/seed are unaffected. **Set to true on the prod worker — prod signups are OPEN (launched 2026-07-07).** Enforced server-side in lib/signups.ts (requestSignupMagicLink, signupWithPassword, submitCoachApplyForm + submitCoachApplication backstop); /signup, /coaches/apply, and the homepage hero render a "coming soon" state when closed. Flipping it off on the prod worker is the emergency close-signups switch (no code deploy). NOTE (2026-07-08, marketing-static change): server-side ENFORCEMENT stays immediate on flip, but the "coming soon" UI lags on the two ISR'd marketing surfaces — the homepage hero and /coaches/apply re-evaluate on a ≤1h revalidate window. /signup itself is force-dynamic (page + form react immediately).
COACH_PAYMENTS_ENABLED=             # Master kill-switch for coach payments (v1 track-only invoicing). Ships ON: only an EXPLICIT falsey value ("false"/"0"/"no"/"off") disables it — unset/anything else = enabled (mirrors the other feature gates' ship-dark-flip-in-prod pattern, but default-on). Checked in lib/coach/payments-access.ts (coachPaymentsFeatureEnabled) alongside the PRO-plan gate (coachCanUsePayments): both must pass for a coach to CREATE/SEND invoices. When off, the /coach/payments page redirects, the REST routes + Server Actions 402 `payments_not_on_plan`, and the recurring-invoice generator no-ops entirely. This is the emergency off-switch if per-invoice cost/bugs appear — flip it on the main worker (no code deploy). Set on the MAIN worker; the consumer's daily cron routes generation through the main worker so it sees the flag there. Read/terminal actions (list, mark-paid, void) are NOT gated so a downgraded/disabled coach can still close out existing invoices.
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY= # Stable Server-Action ID/closure-encryption key. Next.js BASE64-DECODES it (atob) and imports as a raw AES-GCM key, so it MUST be base64 of 32 random bytes — `openssl rand -base64 32` (~44 chars). NOT a 64-char hex string: hex base64-decodes to 48 bytes (384 bits) and importKey throws "DataError: Imported AES key length ... provided 384" at render time on any page with a closure-binding Server Action (2026-06-11 /admin/coaches/[coachId] incident). Same value MUST be set at BUILD time (CI secret + local .env.local) AND on the main worker runtime, or action IDs diverge ("Failed to find Server Action"). Rotate only on a security incident.
TURNSTILE_SECRET_KEY=               # Cloudflare Turnstile secret. Verification fails CLOSED if missing/misnamed (incl. deployed dev). Required in prod by schemas/env.ts.
NEXT_PUBLIC_TURNSTILE_SITE_KEY=     # Matching client widget key. Empty/unset disables the widget (dev); the client then sends the sentinel captchaToken="dev", which the server rejects in prod.
SESSION_TIMEOUT_SECRET=             # HMAC key for the `mic-activity` idle/absolute session-timeout cookie (lib/session-timeout.ts). If UNSET the timeout check is BYPASSED — must be set in prod. `openssl rand -hex 32`.
STEP_UP_SECRET=                     # HMAC key for the `mic-mfa-step` step-up cookie (lib/mfa/step-up.ts) gating destructive actions (account delete, MFA/recovery changes, session revoke, data export). Falls back to SESSION_TIMEOUT_SECRET; if BOTH unset the step-up gate is a no-op — set in prod. `openssl rand -hex 32`. (Behavior: specs/auth-and-sessions.md.)
AI_DAILY_CALL_CAP=                  # Global daily Workers-AI call ceiling for the withAiBudget breaker (lib/ai/budget.ts; atomic D1 counter `ai:calls:<date>` in ops_counters/DB_CORE via lib/ops-counters.ts — moved off the racy KV get-then-put 2026-07-10 so concurrent syncs/fanouts can't undercount past the cap; checkAiUsage reads max(D1, legacy KV) until 2026-08). Default 10,000/day ≈ 200k transactions categorized — a backstop against runaway loops/retry storms, not a working ceiling; raise via this var on genuine traffic growth. The cost-alerts cron's checkAiUsage (2026-07-10) admin-alerts at 80% of this cap. All AI surfaces run under the breaker as of 2026-07-10 — a new unguarded ai.run call site is a review defect (specs/ai-features.md).
AI_ENABLED=                         # Master Workers-AI kill switch (aiDisabled, lib/ai/budget.ts; 2026-07-16). Default ON — only an EXPLICIT falsey value ("false"/"0"/"no"/"off") disables; unset/typo = enabled. Checked at the top of aiBudgetExhausted (before the DB fail-open), so when off EVERY AI surface serves its deterministic fallback — zero model calls, zero counter bumps. Reads the env binding first (the consumer worker has no process.env), then process.env. **Set "false" on BOTH dev workers** (wrangler.jsonc + wrangler.consumer.jsonc dev blocks — deployed dev bills no Workers-AI inference); prod = "true" on both. Flip the two workers' values together, same rule as PLAID_RECURRING_ENABLED. Disables inference only: semantic search skips its vector leg (query embedding is inference); Vectorize reads/writes of pre-existing vectors are unaffected. (specs/ai-features.md §Cost guards.)
MFA_API_ENFORCEMENT=                # /api MFA-gate rollout phase (lib/auth/api-user.ts), closing the bearer-surface MFA gap (an enrolled account's aal1 token could read /api/* data despite mandatory TOTP). "off" (default/unset/typo — fully inert) | "log" (Phase 0: compute + log `mfa_api_would_block`, never deny) | "enforce" (Phase 1: deny an enrolled aal1 caller on data routes → getApiUser returns null → normal 401). Factorless/mfa_exempt accounts unaffected; fail-OPEN on any lookup error. Read directly (also declared in schemas/env.ts for typo visibility). ROLLOUT: deploy with "log", watch tail for a clean window (no legit would-blocks), then set "enforce". Set on the MAIN worker (mobile hits it via /api/*; the consumer worker serves no user data routes). (Behavior: specs/auth-and-sessions.md.)

# Resend
RESEND_API_KEY=                     # Resend API key. Must be set on BOTH workers — the main worker sends transactional emails inline (welcome, billing, Plaid), the consumer worker sends from the email queue.
RESEND_FROM_EMAIL=                  # Optional override for the from-address. Defaults to "noreply@makeitcompound.com".
RESEND_WEBHOOK_SECRET=              # Svix signing secret (whsec_...) for /api/webhooks/resend. When set, the webhook becomes the source of truth for `email_send_counters` and the inline trackEmailSend() defers to it.
RESEND_PLAN_LIMIT=                  # Monthly included send volume of the CURRENT Resend plan (set on BOTH workers). Drives the 0.95 plan-limit stop (deferrable digest mail is skipped past it) and the 80% cost-alert warning (lib/email/plan-limit.ts). DEFAULT (unset) = 3,000/mo — the FREE tier. If the account is on Pro/Scale and this stays unset, the system self-caps at ~6% of paid capacity and silently drops digest mail from ~2,850 sends/mo (log-only, `email_plan_limit_skip`). Update on every plan change; the RESEND_PLAN_LIMIT constant in lib/admin/metrics.ts mirrors the same number for the admin dashboard.

# Marketing
NEXT_PUBLIC_CALENDLY_URL=           # Booking link. Also a wrangler var on the CONSUMER worker (2026-07-09): the coach-nurture drip's email 5 renders it (falls back to /coaches when unset). See specs/background-jobs-and-workers.md §Crons (coach-nurture.ts).
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=
NEXT_PUBLIC_HUBSPOT_PORTAL_ID=      # HubSpot Conversations live-chat widget (na2 hublet), marketing pages ONLY — homepage, /pricing, /contact, /for-coaches via components/marketing/HubSpotChat.tsx. Never the portal (privacy + mobile parity) or the (main) layout (CWV). Unset = widget off (the per-env kill switch). BUILD-time inlined → must be in the committed .env.build.{prod,dev} files AND wrangler.jsonc (same rule as PADDLE_CLIENT_TOKEN/Sanity; guarded by __tests__/build-env.test.ts). HubSpot's script/connect/img/frame/font hosts are allowlisted in lib/csp.ts. Vendor registered on /subprocessors + /cookies + the ISO/SOC2 registers. See specs/marketing-content-legal.md §Live-chat widget.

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
BILLING_PROVIDER=                    # Optional. Unset = paddle. The only accepted value is "paddle"; getBillingProvider() THROWS on "stripe" (fails loud rather than mis-billing). The Paddle provider (lib/billing/providers/paddle.ts) is live and verified in production (2026-07-07). Historical cutover notes (Default Payment Link config + seat charge-before-grant): docs/billing-provider-paddle-findings.md.
PADDLE_API_KEY=                      # Bearer token for the Paddle Billing REST API
PADDLE_ENV=                          # "sandbox" (default) | "production" — selects api base URL
PADDLE_WEBHOOK_SECRET=               # Notification-destination secret; verifies the Paddle-Signature HMAC on /api/webhooks/paddle (lib/billing/providers/paddle.ts)
PADDLE_CLIENT_TOKEN=                 # Public client-side token for Paddle.js (@paddle/paddle-js). Used by the /checkout overlay page (app/checkout) AND the Paddle Retain init (components/billing/PaddleScript) mounted on the marketing homepage + the authenticated /app portal layout. A LIVE token authenticates both Billing and Retain; Retain features only load on live accounts. ALSO seeds the legacy ProfitWell engagement snippet in components/billing/PaddleRetainScripts.tsx (moved out of app/layout.tsx 2026-07-07 — the root-layout placement shipped paddle.js + profitwell.js on EVERY route; the component now mounts only on the marketing homepage and the /app portal layout): the snippet's pw-auth token is derived as `paddletoken_${PADDLE_CLIENT_TOKEN}` (verified against the live profitwell.js request) so the raw-HTML snippet that Paddle's Retain engagement-snippet checker greps for (id="profitwell-js" + public.profitwell.com/js/profitwell.js, loader-only per Paddle's SPA guide) is present — no separate PROFITWELL_TOKEN var needed. Set per-env in wrangler.jsonc (prod `live_…`, dev `test_…`) AND mirrored in the committed `.env.build.{prod,dev}` files — the homepage is statically prerendered since the 2026-07-07 CSP split, so the snippet must be available at BUILD time or the baked HTML omits it until the first ISR revalidation.
PADDLE_MONTHLY_PRICE_ID=             # pri_… consumer Base monthly ($9.99/mo — 2026-06-24 repricing, was $12)
PADDLE_ANNUAL_PRICE_ID=              # pri_… consumer Base annual ($99/yr — 2026-06-24 repricing, was $120)
PADDLE_PLUS_MONTHLY_PRICE_ID=        # pri_… Compound PLUS (upper tier) monthly ($16.99/mo). Drives classifyPaddlePrice → plan_tier='plus' on the subscriptions row (migration 0107). Empty/unset = no Plus checkout + no webhook ever maps to 'plus' (tier safely stays 'base'). Tier is ORTHOGONAL to plan (billing cycle) and is NOT part of the app-access gate; it gates the Plus-only features (Ask AI; AI receipt scanning, 2026-07-15 — capture stays free on base; investment analysis + live Plaid holdings sync; precision bill tracking via the Plaid Recurring stream, 2026-07-10; tax-summary CSV export; automatic home valuation/AVM; HSA vault + FIRE plan, 2026-07-21 — /app/hsa + /app/plan + their /api/hsa/* + /api/planning/* routes are Plus END TO END, tripwire test __tests__/security/plus-gate-hsa-planning.test.ts — monthly PDF reports and the heuristic bill detector are BASE, and manual investment/property entry stays free) via lib/billing/tier.ts → 402 `plus_required` (Phases 1–3 landed 2026-06-24). Set per-env in wrangler.jsonc + wrangler.consumer.jsonc.
PADDLE_PLUS_ANNUAL_PRICE_ID=         # pri_… Compound PLUS annual ($169/yr). Same notes as PADDLE_PLUS_MONTHLY_PRICE_ID.

# Apple IAP (StoreKit 2) — second billing provider, consumer tiers only (docs/apple-iap-plan.md).
# MAIN worker only. All unset = feature DARK (/api/webhooks/apple 503s; /api/billing/apple/verify
# → `apple_not_configured`). Set the three secrets together via `wrangler secret put` from an App
# Store Connect in-app-purchase API key.
APPLE_IAP_ISSUER_ID=                 # ASC issuer id (UUID). Secret.
APPLE_IAP_KEY_ID=                    # Key id of the .p8 in-app-purchase key. Secret.
APPLE_IAP_PRIVATE_KEY=               # The .p8 PKCS#8 PEM (raw or \n-escaped). Secret.
APPLE_IAP_BUNDLE_ID=                 # Optional; defaults to com.makeitcompound.app in code.
APPLE_IAP_ENV=                       # "production" (prod worker) | "sandbox" (dev worker) — wrangler var, already set in wrangler.jsonc. Primary Server API env only: the client ALWAYS falls back to the other env on transaction-not-found, because App Review purchases are SANDBOX transactions against the PROD app. Never remove the fallback.

# Google Play Billing — third billing provider, consumer tiers only (docs/apple-iap-plan.md Part 2).
# MAIN worker only. Secret unset = feature DARK (/api/webhooks/google-play 503s;
# /api/billing/google/verify → `google_not_configured`).
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=    # Service-account key JSON (raw or base64) with androidpublisher access granted in Play Console → API access. Secret via `wrangler secret put`. May be the same GCP SA as FCM_SERVICE_ACCOUNT_JSON once granted Play access.
GOOGLE_PLAY_PACKAGE_NAME=            # Optional; defaults to com.makeitcompound.app in code. wrangler var, set in both env blocks.
GOOGLE_PLAY_RTDN_AUDIENCE=           # Expected OIDC `aud` on Pub/Sub push deliveries to /api/webhooks/google-play — must equal the audience configured on the push subscription. wrangler var (prod: https://makeitcompound.com/api/webhooks/google-play). The webhook 401s deliveries without a valid Google-signed OIDC token when this is set.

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
HOME_VALUE_COST_PER_LOOKUP=          # Est. USD per AVM call for the cost-alert tripwire (checkHomeValueCost). Default 0.20. Monthly spend ≈ auto-sync accounts × this. Preview→add/link calls dedupe via a 600s KV cache keyed on the normalized address (lib/home-value/cached-estimate.ts, 2026-07-10), so one "Add a Home" round trip costs ONE lookup, not two; the monthly refresh cron and the manual "Refresh now" paths bypass the cache on purpose.
HOME_VALUE_REFRESH_BATCH=            # Max property accounts re-estimated per monthly sweep. Default 500.
# Optional resilience tuning (default in code): HOME_VALUE_REQUEST_TIMEOUT_MS,
# HOME_VALUE_RETRY_MAX, HOME_VALUE_RETRY_BASE_DELAY_MS, HOME_VALUE_RETRY_MAX_DELAY_MS.

# Cloudflare platform
CLOUDFLARE_API_TOKEN=                # Token with "Browser Rendering: Edit". Drives all HTML→PDF rendering via the Browser Rendering REST API (lib/pdf/render.ts) — coach snapshot/compliance + transactions exports, AND the consumer's monthly-report cron, which calls renderHtmlToPdf directly (no MAIN_APP proxy) — so this secret MUST be set on BOTH the main worker and the consumer worker, or the cron's PDF step fails for every user while JSON+email still deliver (best-effort, fails closed to "no PDF"). CLOUDFLARE_ACCOUNT_ID (a wrangler var) is the other half.
ANALYTICS_SQL_TOKEN=                 # Optional. Cloudflare API token scoped to Account Analytics Read ONLY — powers the /admin/search-analytics dashboard (lib/admin/search-analytics.ts), reading the `marketing.content_search` / `marketing.blog_answer` metrics lib/analytics/metric.ts writes via the Analytics Engine SQL API. Deliberately a SEPARATE token from CLOUDFLARE_API_TOKEN (Browser Rendering: Edit) — least-privilege, and that token isn't scoped for Analytics reads anyway. Unset = the page shows a "not configured" state, never an error. Main worker only (the admin dashboard doesn't run on the consumer).

# Native push
FCM_SERVICE_ACCOUNT_JSON=            # Service-account JSON (base64 or raw) for FCM HTTP v1. Main worker (notify() pushes) AND consumer worker (Gap-12 winback day-1/day-7 push complement — no-ops without it). Powers native push (Android + iOS via FCM→APNs proxy).

# Native push — Web Push (VAPID). Powers browser push (the FCM var above is native/mobile).
VAPID_PUBLIC_KEY=                    # Public VAPID key (wrangler var, both workers). Read by lib/push/web-push.ts.
VAPID_PRIVATE_KEY=                   # Secret VAPID key (both workers: push-delivery + fanout).
VAPID_SUBJECT=                       # mailto: or URL subject for VAPID JWTs.

# Monitoring
NEXT_PUBLIC_SENTRY_DSN=              # Runtime Sentry DSN — the var the code actually reads (lib/sentry-config.ts, queue-consumer.ts). (The old name `SENTRY_DSN` is NOT read.)
NEXT_PUBLIC_ENVIRONMENT=             # Sentry `environment` tag for the main worker + browser (lib/sentry-config.ts). BUILD-time inlined → must be in the committed .env.build.{prod,dev} files (production/development), not just wrangler.jsonc — runtime-only meant dev events arrived tagged "production" and the Sentry env dropdown showed only prod (fixed 2026-07-13; guarded by __tests__/build-env.test.ts). The consumer worker tags from its runtime ENVIRONMENT var instead (queue-consumer.ts).
SENTRY_AUTH_TOKEN=                   # BUILD-TIME ONLY — @sentry/nextjs source-map upload in CI. Not a runtime worker var.
```

> Infrastructure/binding vars (`CLOUDFLARE_ACCOUNT_ID`, the four `DB_*_ID`s,
> `NEXT_PUBLIC_R2_PUBLIC_URL`, `AI_GATEWAY_URL`, `CONSUMER_WORKER_URL`,
> `NEXT_PUBLIC_SANITY_API_VERSION`, `RESEND_MARKETING_FROM`,
> `COST_MONITOR_TRIGGER_SECRET`) are declared in `wrangler.jsonc` /
> `wrangler.consumer.jsonc`, not set by hand — see those files for the
> authoritative list.

**Rules:**
- Env validated on startup via Zod (`schemas/env.ts`). Hard-required: the Supabase trio, `DATA_ENCRYPTION_KEY`, `RESEND_API_KEY` (plus `TURNSTILE_SECRET_KEY` when `ENVIRONMENT=production`) — the app will not start without them. **Conditionally hard-required in production:** when `ENVIRONMENT=production` AND signups are OPEN (`SIGNUPS_ENABLED=true`) AND the billing provider resolves to Paddle (the default), the superRefine also requires `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_MONTHLY_PRICE_ID`, and `PADDLE_ANNUAL_PRICE_ID` — these fail at deploy/boot rather than silently at the first checkout/webhook (mirrors the Turnstile fail-fast). The requirement is gated on signups being open so the **pre-launch** prod state (signups closed, Paddle/MoR not yet configured) still validates — and so you can't open prod signups without billing wired (the correct launch order). The dev worker (`ENVIRONMENT=development`) is unaffected. **Also hard-required in production (NOT gated on signups — protects existing admin/coach sessions even pre-launch):** `SESSION_TIMEOUT_SECRET` and `ADMIN_EMAIL`. Without `SESSION_TIMEOUT_SECRET` the idle/absolute session cap is skipped AND the step-up MFA gate on destructive actions (which falls back to this secret) becomes a no-op — both fail OPEN, so the superRefine fails the deploy/boot instead (security review 2026-06-25). Without `ADMIN_EMAIL` the `/admin/*` gate and the `/coach/*` admin-bypass fail CLOSED for every `role='admin'` row (2026-07-01, LIFE-4/AUTH-1) — locking out the platform admin rather than widening the gate — so this is required to surface that at deploy instead of at the first locked-out `/admin` visit. Everything else in the schema is optional/feature-gated, and some secrets (`STEP_UP_SECRET`, `MAINTENANCE_BYPASS_TOKEN`, `FCM_SERVICE_ACCOUNT_JSON`, `CLOUDFLARE_API_TOKEN`, `FMP_API_KEY`) are read directly and NOT schema-validated — a typo there fails silently at the feature, not at boot. (`STEP_UP_SECRET` is optional because it falls back to the now-required `SESSION_TIMEOUT_SECRET`.)
- `SUPABASE_SERVICE_ROLE_KEY` and `DATA_ENCRYPTION_KEY` are server-side only — never prefixed with `NEXT_PUBLIC_`.
- Separate values for development and production (no staging env).
- Secrets the consumer worker needs (Resend, encryption, Plaid, `JOBS_TRIGGER_SECRET`, `RESEND_WEBHOOK_SECRET` — without it the consumer's `bumpEmailCounter` double-counts against the webhook and trips the email plan-limit stop early — D1/KV/Queue bindings) must be set on the consumer worker too — see [specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md).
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
- Tests are **jest** (not vitest) at the root; `e2e/` is Playwright. Shared-package
  utils tests run in root jest (`npx jest packages/shared`). The **mobile suite is
  vitest** (`mobile/__tests__/`, own config — mobile is not a workspace); mobile
  verification is `cd mobile && npx tsc --noEmit && npx vitest run && npx expo
  export --platform ios`.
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
- [x] robots.txt configured — `/app/*` routes set to noindex (`app/robots.txt/route.ts` — custom handler, NOT the typed `app/robots.ts` convention, so it can emit Content-Signal directives: prod disallows `/app`, `/coach`, `/admin`, `/studio`, `/auth`, `/api` + `Content-Signal: search=yes, ai-input=yes, ai-train=no`; non-prod workers disallow everything. Agent-discovery surfaces — Link header, `/.well-known/api-catalog`, Cloudflare Markdown for Agents — in [specs/marketing-content-legal.md](specs/marketing-content-legal.md) §Agent discovery)
- [ ] Privacy Policy and Terms of Service live and linked from footer and login page
- [ ] All `[PLACEHOLDER]` markers resolved — `grep -rn "\[PLACEHOLDER" app/ components/ public/` (use plain grep, not ripgrep — rg skips the hidden `public/.well-known/` dir where the Android SHA-256 marker lives; the Apple TEAMID marker is in `app/well-known/apple-app-site-association/route.ts` since 2026-07-23)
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
- [ ] Fill in iOS team ID (`app/well-known/apple-app-site-association/route.ts`) + Android SHA-256 (`public/.well-known/assetlinks.json`)
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV with real values (the in-app `UpdateGate` kill switch reads these; unset = fail-open, nobody is ever blocked)
- [ ] Set EAS project env vars (`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_SENTRY_DSN`) — `mobile/eas.json` carries API URL + ENV + the `EXPO_PUBLIC_TURNSTILE_SITE_KEY` per build profile (the site key MUST be in **every** profile, not just production — see the Mobile-section Turnstile gotcha)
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
