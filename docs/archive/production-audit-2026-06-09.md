# Compound Codebase Audit Report
Generated: 2026-06-09

> **ARCHIVED — point-in-time production audit (2026-06-09).** Remediation was closed 2026-06-10. Some findings are now stale: it references Stripe (removed 2026-06-16; Paddle is the sole provider) and a migration count frozen at that date. Kept for provenance (DLQ design, scrypt memoization reasoning). For current state see `docs/architecture/` and `specs/`.

Read-only audit covering security, performance, caching, perceived performance,
UI/visual design, API design, observability, infrastructure, code quality,
Stripe, Plaid, and multi-tenancy. Method: full reads of the security-critical
files (middleware, encryption, auth helpers, webhook handlers, coach access,
wrangler configs) plus codebase-wide pattern sweeps (auth coverage across all
115 API routes, `SELECT *`, `console.log`, `any`, empty catches, OFFSET
pagination, Turnstile call sites, loading/error boundary coverage, optimistic-UI
hooks). Prompt-template assumptions were corrected to reality: 6 D1 DBs (not 4),
Next.js 16 on Cloudflare Workers via OpenNext (not Pages), workers in
`src/workers/`, Resend (not Postmark), D1 Sessions-API bookmarks (not a
`cf-d1-bookmark` cookie).

## Executive Summary

The codebase is in excellent production shape — meaningfully better than a
typical pre-launch audit target. **0 CRITICAL, 1 HIGH, 3 MEDIUM** findings, plus
a handful of LOW/INFO improvements. The hygiene sweeps came back essentially
clean: zero `SELECT *`, zero `console.log` in production paths, zero OFFSET
pagination (cursor-based throughout), five `as any` total, no `@ts-ignore`, and
only two (benign, localStorage) empty catch blocks across ~92k lines. Both
payment-provider webhooks verify signatures and are idempotent; tenant scoping
and coach→client isolation are enforced through dedicated helpers; encryption
is AES-256-GCM with key versioning that fails closed in production. The single
HIGH finding is a committed test-mode Stripe secret key in the wrangler configs;
the main structural gaps are missing dead-letter queues and an unmemoized scrypt
on the hot path of a CPU-bound worker.

## Critical Findings

None.

## High Priority Findings

### H-1 · Test-mode Stripe secret key committed in plaintext
- **Files:** [wrangler.consumer.jsonc:384](../../wrangler.consumer.jsonc), [wrangler.jsonc:466](../../wrangler.jsonc)
- **Category:** Infrastructure / Security (§9.1, §1.1)
- **Issue:** The dev environment's `STRIPE_SECRET_KEY` (`sk_test_…`) is committed
  in the `[vars]` block of both wrangler configs. It's test-mode (no live-money
  exposure), but it's a functioning secret key in source control — anyone with
  repo access can read/manipulate the Stripe **test** environment, it violates
  the project's own "no hardcoded secrets anywhere" rule (CLAUDE.md pre-deploy
  checklist), and the pattern invites a live key landing in the same block later.
  Note the prod env correctly omits it (set via `wrangler secret`).
- **Fix:** `wrangler secret put STRIPE_SECRET_KEY --env dev` on both workers,
  delete the two `vars` entries, and **roll the test key** in the Stripe
  Dashboard (it's burned the moment it's in git history). Consider a CI grep
  gate for `sk_(test|live)_` in tracked files.

## Medium Priority Findings

### M-1 · No dead-letter queue on any of the five queues
- **File:** [wrangler.consumer.jsonc:74–113](../../wrangler.consumer.jsonc) (and the mirrored `env.dev` block)
- **Category:** Infrastructure (§9.3)
- **Issue:** All five consumers (`plaid`, `stripe`, `email`, `fanout`,
  `sync-trigger`) set `max_retries: 3` but no `dead_letter_queue`. After three
  failed deliveries a message is silently dropped. Plaid sync has a real
  backstop (the `*/30` reconcile cron re-claims stuck jobs), but a dropped
  **email** or **fanout** message is simply lost with no record.
- **Fix:** Add `"dead_letter_queue": "compound-dlq"` to each consumer, create
  the queue, and add a minimal DLQ consumer branch in
  `src/workers/queue-consumer.ts` that logs the payload to Sentry and writes a
  row to `compound-audit` for replay.

### M-2 · scrypt key derivation runs unmemoized on every encrypt/decrypt
- **File:** [lib/encryption.ts:79–86](../../lib/encryption.ts)
- **Category:** Performance (§2.3)
- **Issue:** `deriveKey()` calls `scryptSync(raw, salt, 32, { N: 16384 })` on
  every `encrypt()`/`decrypt()` call. Profiling (memory: the worker is
  CPU-bound, not D1-bound) makes this a real tax: a Plaid sync decrypting the
  access token + cursor for several items re-derives the same key each time,
  and N=16384 scrypt is milliseconds of pure CPU per call inside a worker with
  a 10s CPU cap.
- **Fix:** Memoize the derived key in a module-level `Map<string, Buffer>`
  keyed by `${domain}:${version}` — env vars are immutable per isolate, so the
  cache is sound. One-line change, no format impact.

### M-3 · Email queue loss has no user-visible or admin-visible trace
- **Files:** [wrangler.consumer.jsonc:88–92](../../wrangler.consumer.jsonc), `src/workers/queue-consumer.ts` (email batch handler)
- **Category:** Observability (§8.3)
- **Issue:** Compounding M-1: transactional email (billing receipts, payment-
  failed dunning, trial reminders) flows through `compound-email-queue` with
  retries=3, no DLQ, and no send-failure counter that distinguishes "Resend
  rejected" (logged) from "message expired out of the queue" (invisible). The
  Resend webhook (`email_send_counters`) covers delivered mail, not mail that
  never reached Resend.
- **Fix:** Covered by the M-1 DLQ; additionally emit a `writeMetric` on email
  batch failure so a drop shows on the admin dashboard.

## Low / Informational Findings

### Security
- **L-1 (INFO)** [middleware.ts:872](../../middleware.ts) — `/api/*` is excluded
  from middleware by design ("they enforce their own auth"). Verified: all 115
  routes either call `getApiUser()`/`requireAdmin`, verify a webhook signature,
  check a shared secret (`JOBS_TRIGGER_SECRET`/`HEALTH_CHECK_SECRET`/Sanity
  header), or are documented-public with KV rate limits (`share/[shareId]`,
  `unsubscribe` HMAC token, `csp-report`, `vitals`, `mobile/version`,
  `public/funds/search`, `r2/[...key]` unguessable keys). No unauthenticated
  state-mutating route found. The contract is one missed import away from a
  hole, though — a lint rule (or test) asserting every `app/api/**/route.ts`
  references an auth mechanism would freeze this in place.
- **L-2 (INFO)** [next.config.ts:23](../../next.config.ts) — `X-XSS-Protection: 1;
  mode=block` is deprecated; current guidance is `0` (or omit) since the legacy
  auditor itself enabled exfiltration bugs in old browsers. Harmless on modern
  browsers; change at leisure.
- **L-3 (INFO)** [lib/csp.ts:55](../../lib/csp.ts) — `'unsafe-eval'` retained in
  script-src for Recharts/Sanity/dev, already flagged in-file as "remove
  post-GA if audit shows it unused". Re-test after GA; it's the one soft spot in
  an otherwise strict CSP (nonce + strict-dynamic + SRI, frame-ancestors none).
- **L-4 (INFO)** [lib/rate-limit.ts:38](../../lib/rate-limit.ts) — the in-process
  limiter is per-isolate and the KV limiter is non-atomic; both are documented
  as defense-in-depth with the Cloudflare WAF rule
  (`scripts/deploy-cf-security.mjs`) as the hard ceiling. Acceptable as
  designed; do not let a future endpoint use `rateLimit()` alone as its only
  abuse control.
- **L-5 (LOW)** [app/api/dev/seed/route.ts:178,206](../../app/api/dev/seed/route.ts)
  — `insert(txns as any)` ×2 in the dev seed route. Confirm the route is
  unreachable in prod (it greps as gated, but it's the kind of route worth a
  hard `ENVIRONMENT === "development"` assert at the top if not already).

### Performance & Caching
- **L-6 (INFO)** — No `SELECT *`, no OFFSET pagination anywhere in `app/`,
  `lib/`, `src/`; transactions use opaque base64 (date,id) cursors
  ([app/(app)/app/transactions/page.tsx:53–66](../../app/(app)/app/transactions/page.tsx)).
  KV cache inventory all carries TTLs (profile 30s, gate rows 60s,
  dashboard-agg 6h, wealth 1h, coach directory ~10min) with documented bust
  hooks. Middleware collapses profile+gate reads into one `Promise.all` and
  skips the maintenance KV read per isolate after first clear. No findings.
- **L-7 (LOW)** — No list virtualization on the transaction table. Currently
  fine because cursor pagination bounds the DOM server-side; revisit only if a
  "load all" view ever renders 500+ rows (then `@tanstack/react-virtual`).
- **L-8 (INFO)** — Known constraint, not a bug: the per-request CSP nonce keeps
  all of `/app/*` dynamically rendered (no ISR/PPR). Marketing pages are
  correctly carved out with `s-maxage=300` + edge-cache short-circuit before
  the Supabase slow path ([middleware.ts:299–321](../../middleware.ts)).

### Perceived Performance & Optimistic UI
- **L-9 (LOW)** — `useOptimistic` is used on 4 surfaces (accounts, goals/debts,
  subscriptions, notifications bell) and `useTransition` in 31 files, but the
  two highest-frequency mutations — transaction categorization and budget
  inline edits — still round-trip before reflecting. Candidates for
  `useOptimistic` with rollback; the shared-helper architecture makes this a
  client-component-only change.
- **L-10 (LOW)** — Coach client detail (`app/(coach)/coach/clients/[id]`), the
  heaviest coach page, has no segment-level `loading.tsx`; it falls back to the
  group-level `app/(coach)/loading.tsx`, so navigation between two clients
  shows a generic group skeleton rather than a client-page-shaped one. Add a
  segment skeleton mirroring the snapshot/notes layout.
- **L-11 (INFO)** — Skeleton quality is high where present: content-shaped,
  `animate-pulse`, dark-mode aware (e.g.
  [transactions/loading.tsx](../../app/(app)/app/transactions/loading.tsx)).
  19 `loading.tsx` files under `(app)` + group-level fallbacks mean every
  portal segment has *a* boundary. `window.location.href` uses are all
  legitimate external/full-reload targets (Stripe portal/checkout, step-up
  re-auth) — no in-app `<a href>` regressions found.

### UI / Frontend (Technical)
- **L-12 (INFO)** — `tsconfig` strict; 5 `as any` total (3 are the same
  `file.stream()` cast for `@cloudflare/workers-types` in the avatar/logo
  upload routes — fine; consider a typed `toWebStream()` helper to kill all
  three). Zero `@ts-ignore`. Two empty catches, both guarding `localStorage`
  in [components/coach/SessionBriefCard.tsx:60–62](../../components/coach/SessionBriefCard.tsx) — benign.
- **L-13 (LOW)** — Raw `<img>` ×3: `MerchantAvatar` (Plaid logo CDN —
  intentional, domain isn't in `next/image` remotePatterns), `UserAvatar`, and
  the MFA QR (data URI — `next/image` not applicable). If avatar bytes start
  mattering, add `assets.makeitcompound.com` paths through `next/image`
  (pattern already allowed in [next.config.ts:96–109](../../next.config.ts)).

### Visual Design & UX Quality
- **L-14 (MEDIUM-leaning-LOW)** [app/globals.css:9–13](../../app/globals.css) —
  only 5 brand tokens are defined (`brand-green/gold/cream/black/green-light`);
  there are **no semantic status tokens** (success/warning/danger). Status
  colors are raw palette classes scattered through components (e.g.
  [BudgetEditor.tsx:184,412](../../app/(app)/app/budget/BudgetEditor.tsx) uses
  `emerald-50/700`, `rose-400` directly). Convention is consistent today
  (emerald=positive, rose=negative, amber=warn) but only by discipline.
  **Fix:** add `--color-success`, `--color-warning`, `--color-danger` (+
  `-soft` background variants) to the `@theme` block and migrate by grep
  (`emerald-`, `rose-`, `amber-` in status contexts) over time.
- **L-15 (INFO)** — `tabular-nums` is applied in 20 files for dollar columns;
  currency formatting is centralized in [lib/format.ts](../../lib/format.ts)
  (`fmtCents`/`fmtDelta`/`fmtCentsShort`) — no raw unformatted number output
  found in the sampled financial surfaces.
- **L-16 (NEEDS_VISUAL_REVIEW)** — Code-level signals are good (PageShell/
  PageHeader convention, consistent rounded-xl/2xl card language, dark-mode
  classes throughout), but three judgments need a rendered pass: (1) key-number
  dominance on the dashboard vs. its supporting stat strip, (2) marketing ↔
  app type-scale consistency, (3) >4 hue count on the analytics page (charts).
  Use `npm run preview` + the e2e screenshot harness.
- **L-17 (LOW)** — `inputMode="decimal"` is present on currency inputs in 8
  files (budget, forecast, interest, retirement, accounts) — spot-checks found
  no offender, but there is no shared `<CurrencyInput>` primitive, so each new
  form re-implements formatting. Consider extracting one (with
  format-as-you-type) to make L-14/L-17 regressions structural rather than
  review-caught.

### API Design
- **L-18 (INFO)** — `apiError()` adoption is 101/115 routes. The 14
  non-importers are webhooks (Plaid/Stripe/Resend/Sanity — provider-dictated
  response shapes), `health`, `csp-report`, `vitals`, `r2`, internal
  worker-to-worker, `dev/seed`, and 3 auth flow routes that redirect rather
  than return JSON. The "~22 legacy routes" backlog from CLAUDE.md is
  effectively done; update that line.
- **L-19 (INFO)** — Webhook idempotency verified both providers: Stripe dedupes
  on `event.id` in `webhook_events` ([app/api/webhooks/stripe/route.ts:8–14](../../app/api/webhooks/stripe/route.ts)),
  Plaid dedupes on the signature-verified body SHA-256 reused as the
  idempotency key ([app/api/plaid/webhook/route.ts:40–51](../../app/api/plaid/webhook/route.ts)) — a nice touch.

### Observability
- **L-20 (INFO)** — Sentry architecture is intentional and documented: consumer
  worker wrapped with `@sentry/cloudflare` `withSentry`
  ([src/workers/queue-consumer.ts:41](../../src/workers/queue-consumer.ts)); main
  worker can't bundle `@sentry/nextjs` (Node-only transitive imports under
  esbuild) so it forwards via `logger.error → consumer /__sentry-forward` plus
  Workers Observability OTLP destinations (`sentry-logs`/`sentry-traces` in
  both wrangler configs; traces `persist: false` on the consumer to control
  cost). Browser uses `instrumentation-client.ts`. The deadlock comment at
  [queue-consumer.ts:178–185](../../src/workers/queue-consumer.ts) (never `await
  Sentry.flush()` in scheduled handlers) shows the §2.3 concern is already
  handled.
- **L-21 (INFO)** — `/api/health` requires `x-health-token`/Bearer
  `HEALTH_CHECK_SECRET` read at call time. 90-day audit archive to R2 is wired
  in [src/workers/cron/daily.ts](../../src/workers/cron/daily.ts) with gzip NDJSON.

### Infrastructure & Code Quality
- **L-22 (INFO)** — `schemas/env.ts` Zod-validates ~47 vars with prod-required
  refinements (incl. the Turnstile fail-closed and trailing-space-name guards).
  Migrations are sequential through 0081 with `-- Apply to:` routing enforced
  by the migrate script.
- **L-23 (LOW)** — npm audit: **0 high/critical, 20 moderate**, all from three
  transitive advisories (`uuid` v3/v5/v6 buffer bounds, `js-yaml` `<<`
  prototype pollution, `postcss` `</style>` stringify XSS) via the Sanity CLI
  and Next toolchains — none reachable from runtime worker code. Clears the
  deploy gate; resolves as Sanity/Next ship bumps.
- **L-24 (INFO)** — TODO census: 4, all pointing at the documented
  investments-transactions out-of-scope item. No FIXME/HACK. Feature flags via
  the Cloudflare Flagship binding (`FLAGS`), not hardcoded booleans.

### Stripe & Plaid
- **L-25 (INFO)** — All five price IDs flow from env
  (`STRIPE_{MONTHLY,ANNUAL}_PRICE_ID`, `STRIPE_COACH_{STARTER,GROWTH,PRO}_PRICE_ID`)
  through `planForPriceId`/`coachPlanForPriceId`; price IDs in `[vars]` are
  fine (identifiers, not secrets). Webhook covers
  `customer.subscription.{created,updated,deleted}`,
  `invoice.payment_{succeeded,failed}`, and `trial_will_end`, with
  payment-failed email + admin churn notification wired. Subscription gating
  runs on **every** portal request via middleware (`gateForApp` on the
  60s-cached gate rows), incl. coach-bundled and household-member bundling.
  Cancellation revokes Plaid items
  ([stripe/route.ts:354–357](../../app/api/webhooks/stripe/route.ts) →
  `revokeAllUserPlaidItems(…, "subscription_cancelled")`), and account deletion
  revokes via the durable workflow step
  ([src/workers/workflows/account-deletion.ts:79–82](../../src/workers/workflows/account-deletion.ts)).
- **L-26 (INFO)** — Plaid webhook: JWT signature verification (jose, key by
  `kid`, 5-min max age, body-hash match) failing **closed** in production;
  event coverage includes `SYNC_UPDATES_AVAILABLE`, legacy
  `INITIAL/HISTORICAL/DEFAULT_UPDATE`, `TRANSACTIONS_REMOVED`, `ITEM_ERROR`
  (`ITEM_LOGIN_REQUIRED` → `needs_reauth`), `PENDING_EXPIRATION`,
  `USER_PERMISSION_REVOKED`, plus HOLDINGS/RECURRING streams. Re-auth surfaces
  via `components/portal/ReauthBanner.tsx` + update-mode Link in
  `PlaidLinkButton`. Cost tracking per connected account with tripwire alerts
  in [src/workers/cron/cost-alerts.ts](../../src/workers/cron/cost-alerts.ts).
  Tokens AES-256-GCM at rest with the legacy-hex compatibility shim
  ([lib/encryption.ts:180–202](../../lib/encryption.ts)).

### Multi-Tenancy
- **L-27 (INFO)** — `assertCoachAccess()` ([lib/coach/access.ts:23–54](../../lib/coach/access.ts))
  requires an **active** `coach_connections` row (pending invites grant
  nothing) and is called in all 13 coach data surfaces (33 call sites), each
  paired with `logCoachAccess` writes. `lib/mutations/*` helpers take `userId`
  as a required parameter and scope every WHERE. Admin gate = role **and**
  `ADMIN_EMAIL` match, failing closed on profile-lookup errors, 404 (not 403)
  for non-enumeration; spoofable `x-mic-*` identity headers are stripped at
  middleware entry ([middleware.ts:62–64,107–109](../../middleware.ts)). No
  cross-tenant query found.

## Section Scores

| Area | Score (1–10) | Top Finding |
|------|-------------|-------------|
| Security | 9 | Test Stripe key in git (H-1); everything else exemplary |
| Performance | 8 | Unmemoized scrypt on CPU-bound worker (M-2) |
| Caching | 9 | TTL'd + bust-hooked throughout; no stale-forever keys |
| Perceived Performance & Optimistic UI | 8 | Top-2 mutations not yet optimistic (L-9) |
| UI / Frontend (Technical) | 9 | 5 `as any` total; strict mode everywhere |
| Visual Design & UX Quality | 8 | No semantic status color tokens (L-14) |
| API Design | 9 | apiError at 101/115; consistent codes |
| Observability | 8 | Email-drop blind spot (M-3); Sentry split is sound |
| Infrastructure | 7.5 | Committed test key (H-1) + no DLQs (M-1) |
| Code Quality | 9.5 | Cleanest sweep results of any section |
| Stripe / Billing | 9 | Full event coverage, idempotent, cancellation→revoke |
| Plaid Integration | 9 | Fail-closed signatures, full event matrix, cost tripwires |
| Multi-Tenancy | 9 | Active-connection gate + access logging everywhere |

## Remediation status (2026-06-10)

All actionable findings were implemented on 2026-06-10 (mobile-side work
explicitly out of scope for that pass):

- **H-1** — `STRIPE_SECRET_KEY` removed from both wrangler `env.dev` vars
  blocks; CI grep gate for `(sk|rk)_(test|live)_` added to the `secret-scan`
  job. **Manual steps still open:** (1) roll the test key in the Stripe
  Dashboard (it remains in git history), (2) after the next dev deploy drops
  the old plaintext var binding, `wrangler secret put STRIPE_SECRET_KEY --env
  dev` on both workers with the NEW key (the secrets API refuses while the
  deployed worker still has the plaintext var binding; note the CI main-worker
  deploy uses `--keep-vars`, so the main dev worker's stale var must be
  removed via dashboard or a non-`--keep-vars` deploy).
- **M-1 / M-3** — `dead_letter_queue: compound-dlq[-dev]` on all five
  consumers; queues created; `handleDeadLetterBatch` logs to Sentry + writes
  the payload to compound-audit + emits `queue.dead_letter`;
  `email.message_failed` metric on email batch failure. The queue dispatch
  switch also now normalizes the `-dev` suffix (previously dev plaid/stripe/
  email batches fell through to `unknown_queue` and were acked unprocessed).
- **M-2** — `deriveKey()` memoized per (domain, version, passphrase).
- **L-1** — `__tests__/security/api-route-auth.test.ts` freezes the
  every-route-authenticates invariant with an explicit PUBLIC_ROUTES allowlist.
- **L-2** — `X-XSS-Protection: 0`.
- **L-5** — verified already closed: `dev/seed` hard-gates on
  `ENVIRONMENT !== "development"` → 404 and requires `getApiUser()`.
- **L-9** — verified already closed in current code: transaction
  categorization (`TransactionRow.handleCategoryChange`) and budget inline
  edits (`InlineAmount`) are both optimistic with rollback.
- **L-10** — segment skeleton at `app/(coach)/coach/clients/[id]/loading.tsx`.
- **L-14** — semantic `--color-success/warning/danger` (+`-soft`) tokens in
  `app/globals.css`; existing raw palette classes migrate opportunistically.
- **L-18** — CLAUDE.md already says "14 remain as of 2026-06-09"; no change.
- **L-16** (visual review) is the only finding not addressed — it requires a
  rendered pass, not a code change.

## Recommended Fix Order

1. **H-1** — Move dev `STRIPE_SECRET_KEY` to `wrangler secret`, roll the test key. (15 min, closes the only HIGH)
2. **M-1** — Add `dead_letter_queue` to all five consumers + DLQ alert branch. (~1 hr)
3. **M-2** — Memoize `deriveKey()` per (domain, version). (10 min, CPU win on every sync)
4. **M-3** — `writeMetric` on email batch failure. (30 min, rides on #2's DLQ)
5. **L-14** — Add semantic `--color-success/warning/danger` tokens; migrate status classes opportunistically. (1 hr initial)
6. **L-9** — `useOptimistic` on transaction categorization, then budget inline edits. (half day)
7. **L-10** — Segment `loading.tsx` for `coach/clients/[id]`. (30 min)
8. **L-1** — Lint/test gate asserting every API route imports an auth mechanism. (1–2 hrs, freezes the strongest invariant)
9. **L-2** — Set `X-XSS-Protection: 0`. (1 min, ride-along)
10. **L-18** — Update CLAUDE.md's "~22 legacy routes" note to reflect reality. (doc-only)
