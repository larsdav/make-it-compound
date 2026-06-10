# Test Coverage Analysis — 2026-05-23

> **STALE — point-in-time snapshot.** The suite has since grown from 577 to
> 2,400+ tests (2026-06-10), and the headline gaps this doc calls out have
> largely been closed: Stripe + Plaid webhook handler tests
> (`__tests__/app/api/webhooks/stripe.test.ts`, `__tests__/app/api/plaid/webhook.test.ts`),
> Plaid sync (`plaid-sync-pagination`, `plaid-trigger-initial-sync`,
> `lib/queue/sync-queue`), MFA actions (`__tests__/app/settings/mfa-actions.test.ts`),
> and an every-route-authenticates invariant test
> (`__tests__/security/api-route-auth.test.ts`). Re-run
> `npm test -- --coverage` for current numbers before acting on anything below.

Snapshot from `npm test -- --coverage` on branch `claude/test-coverage-analysis-pJh8r`.

## Headline numbers

| Metric     | Actual  | Threshold in `jest.config.ts` |
|------------|---------|-------------------------------|
| Statements | 17.6%   | 80%                           |
| Branches   | 59.7%   | 70%                           |
| Functions  | 31.2%   | 80%                           |
| Lines      | 17.6%   | 80%                           |

Tests pass (577 / 577 across 48 suites) but the configured thresholds are not enforced in CI — every threshold currently fails. The branch number looks healthy only because branch coverage is computed against executed files; with so much code never loaded, the denominator is small.

**148 source files ≥ 100 SLOC have 0% line coverage.** 57 of 68 API route files (84%) are completely untested.

## Coverage by area (sorted by risk)

| Area                                          | Lines % | SLOC  | Files |
|-----------------------------------------------|---------|-------|-------|
| `lib/ai/*` (all AI surfaces)                  | 0.0%    | 1,277 | 14    |
| Webhook routes (`app/api/webhooks/*`)         | 0.0%    | 724   | 3     |
| `lib/mfa/*`                                   | 0.0%    | 1,147 | 11    |
| Cron / job routes (`app/api/jobs/*`, workers) | 0.0%    | 189+  | 4     |
| Reports (`lib/reports/*`, `/app/reports`)     | 0.0%    | 548   | 4     |
| Wins generator (`lib/wins`)                   | 0.0%    | 331   | 2     |
| Admin pages (`app/(admin)/*`)                 | 0.0%    | 2,213 | 19    |
| Coach pages (`app/(coach)/*`)                 | 0.0%    | 1,491 | 16    |
| Stripe billing                                | 5.8%    | 761   | 6     |
| Auth sign-in / callback flows                 | 5.7%    | 2,082 | 19    |
| Recurring detection (`lib/recurring.ts`)      | 9.7%    | 704   | 2     |
| Onboarding (`lib/onboarding`, wizard)         | 12.3%   | 1,232 | 8     |
| Plaid integration (`lib/plaid/*` incl. sync)  | 13.2%   | 2,266 | 10    |
| `lib/email.ts`                                | 23.9%   | 764   | 1     |
| `lib/coach/*`                                 | 38.1%   | 1,029 | 6     |
| `lib/queue/*`                                 | 74.0%   | 974   | 6     |
| `lib/lifecycle/*`                             | 73.4%   | 753   | 2     |
| `lib/audit.ts`                                | 81.7%   | 416   | 1     |
| `lib/anomaly.ts`                              | 97.2%   | 290   | 1     |

`src/workers/*` (cron worker, queue consumer, notification hub Durable Object) is not even in `collectCoverageFrom` — invisible to the report.

## Where to invest, ranked by blast radius

### 1. Stripe + Plaid webhook handlers (0% / 5.8%)
`app/api/webhooks/stripe/route.ts` (444 SLOC) and `app/api/plaid/webhook/route.ts` (281 SLOC) are the single sources of truth for subscription state and transaction sync. Bugs here corrupt billing, gate the wrong users out of `/app/*`, or silently drop syncs. The webhook signature verification, idempotency via `webhook_events`, and the `subscriptionKindForPriceId()` dispatch (consumer vs coach) are exactly the kind of branching logic unit tests are best at. Tests should cover:
- Signature mismatch → 400
- Duplicate `event.id` → no-op idempotent path
- `customer.subscription.deleted` → cancellation + `revokeAllUserPlaidItems` called
- Coach vs consumer price ID routing into the correct table
- Plaid `TRANSACTIONS:SYNC_UPDATES_AVAILABLE` vs legacy codes → both enqueue
- `ITEM:ERROR` + `ITEM_LOGIN_REQUIRED` → `plaid_items.status = 'needs_reauth'`

### 2. `lib/plaid/sync.ts` (605 SLOC, 0%)
The cursor handoff between first-time `/transactions/get` and steady-state `/transactions/sync` is the whole money-path of the product. Pagination loops + persistence-after-each-page are the kind of code that breaks in subtle ways when Plaid changes the response shape. Mock the Plaid client and assert: cursor advances, pages persist incrementally, retries on 429.

### 3. Stripe checkout + portal routes + `lib/stripe.ts`
The recent note in `CLAUDE.md` says the Subscribe button was silently hung in production because the SDK used the wrong HTTP client. That is exactly the regression a smoke test of `createCheckoutSession` against a mocked Stripe could catch. Also test `gateForApp()` matrix (consumer + coach status combinations) — the coach-bundling rule is business-critical and easy to break.

### 4. AI surfaces (`lib/ai/*`, 0% across 14 files)
The CLAUDE.md mandates "every AI call must have a deterministic fallback" and "Vectorize queries MUST filter by userId." Neither rule is currently enforced by tests. High-leverage tests:
- `categorize.ts`: malformed model output → fallback category, never throws
- `embeddings.ts` / `transaction-search.ts`: every `VECTORIZE.query` call includes `filter: { userId: { $eq: ... } }` (a cross-user-isolation test in the spirit of the existing `__tests__/security/cross-user-isolation.test.ts`)
- KV cache TTLs match the documented values
- AI Gateway URL is read from env (regression guard)

### 5. MFA (`lib/mfa/*`, 1,147 SLOC, 0%)
TOTP enrollment, verification, and recovery codes have zero tests. Auth + crypto is the last place to ship untested code. At minimum: secret generation, code window tolerance, single-use recovery code consumption, replay rejection.

### 6. Cron jobs + queue consumer (`src/workers/*`)
Daily cron runs retention (archive + delete), cost-alert checks, orphan detection, and D1 size monitoring — all gated by thresholds and dedup keys (`cost_alert_history`). One bug here = silent data loss or a billing alert that never fires. These files aren't even in `collectCoverageFrom`; add them, then test:
- `archiveOldTransactions` writes the right NDJSON + upserts `transaction_monthly_summary` + deletes only the archived rows
- `checkCostThresholds` fires exactly once per (metric, threshold, month)
- `runDailyCron` is resilient to a single step throwing — others still execute

### 7. Auth sign-in actions + `/auth/callback` (5.7%)
Magic-link rate-limiting (5/email/15min), invitation cookie consumption in `/auth/callback`, and the redirect-to-`/app/onboarding` logic for new users are all untested. The flow is the front door of the product.

### 8. Coach platform (`app/(coach)/*` 0%, `lib/coach/*` 38%)
`lib/coach/limits.ts` is the single source of truth for the client cap and is already tested. But the gating cheat-sheet in CLAUDE.md (`/coach/clients/[id]/notes` requires coach AND NOT admin, etc.) is enforced in page-level server components with zero tests. The privacy boundary on `session_notes` deserves an integration-style test that pretends to be admin and asserts the notes endpoint returns 404.

### 9. `lib/recurring.ts` (512 SLOC, 9.7%)
Subscription/recurring-charge detection drives the `/app/subscriptions` page and the renewal-warning notifications. Plenty of edge cases (cadence inference, merchant-name normalization, debounce of one-off charges) — a unit-test sweet spot.

## Configuration fixes (cheap, high signal)

1. **Enforce thresholds gradually.** Current `jest.config.ts` thresholds (80/70/80/80) are aspirational and fail every run. Either drop them to the actual baseline (e.g. 17/55/30/17) and ratchet up, or set per-directory thresholds — high bars for `lib/queue`, `lib/lifecycle`, `lib/anomaly` (already at 70–97%); 0% floors elsewhere just to detect regression. Right now the threshold check is noise.
2. **Add `src/workers/**` to `collectCoverageFrom`.** Cron + queue consumer + Durable Object are first-class production code; excluding them hides risk.
3. **Run coverage in CI** with `--coverageReporters=json-summary` and post the delta on PRs so coverage drops are visible at review time.
4. **Add an ESLint or Danger rule** that flags any new file under `app/api/**` without a sibling test in `__tests__/app/api/**`.

## Bottom line

Test investment so far is concentrated in pure domain helpers (`schemas/*`, `lib/anomaly`, `lib/audit`, `lib/queue`, `lib/lifecycle`) — which is the right starting point. The gap is the **integration boundary**: webhooks, Plaid sync, Stripe gating, AI calls, cron jobs. That's also where production incidents land. The three changes with the best return on effort are:

1. Stripe + Plaid webhook handler tests (catches billing/sync regressions)
2. `lib/plaid/sync.ts` cursor + pagination tests (catches data-loss bugs)
3. Adding `src/workers/*` to coverage and writing daily-cron step tests (catches silent retention/alert failures)
