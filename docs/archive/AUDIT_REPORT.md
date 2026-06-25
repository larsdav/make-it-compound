# Compound Codebase Audit Report

> **ARCHIVED — point-in-time codebase audit (2026-06-12).** Kept for provenance. May be stale on billing (Paddle replaced Stripe 2026-06-16) and infra (6 D1 DBs). For current state see `docs/architecture/` and `specs/`.

**Date:** 2026-06-12
**Auditor:** Claude Code (Gap 14 — full post-build sweep)
**Build state:** Sprints 1–7 (incl. Envelope), Gaps 1–13 complete

## Summary

- Critical issues found: **0**
- High issues found: **1** (fixed)
- Medium issues found: **5** (4 fixed, 1 open)
- Low issues found: **6** (3 fixed, 3 open/accepted)
- Total issues found: **12**
- Issues fixed in this session: **8**
- Open items (require follow-up): **4**

Note on scope mapping: the audit prompt was written against a generic plan;
where it conflicted with this repo's actual architecture (six methods not
five, `src/db/migrations/00xx` numbering not `migrations/0022`,
`households`/`household_invitations` + `profiles.household_id` instead of a
`household_members` table, jest not vitest), the running code and the specs
took precedence, per CLAUDE.md.

---

## High issues

### H-1. Admin audit rows written outside the tamper-evident hash chain
**File(s):** `app/api/admin/invite/route.ts`, `app/api/admin/invite/resend/route.ts`, `app/(app)/_actions/coach.ts`
**Description:** Three call sites wrote raw `INSERT INTO audit_log (id, user_id, action, metadata)` rows (`'invite_created'`, `'invite_resent'`, `'admin_send_summary_email'`). These rows have `row_hash = NULL`, so the chain verifier (`verifyAuditChain`, which filters `row_hash IS NOT NULL`) never sees them — admin actions were recorded but **not tamper-evident**, and the action strings were outside the typed `AuditAction` union. They also lacked IP/user-agent capture.
**Fix applied:** All three converted to the hash-chained writers (`writeAuditLog` / `auditAction`) with typed actions `admin.invite_sent`, `admin.invite_resent` (new union member), `admin.summary_email_sent`. No existing consumer queried the old raw strings (verified by grep).

---

## Medium issues

### M-1. Budget financial writes missing audit-log entries
**File(s):** `app/(app)/_actions/budget.ts`, `app/api/budget/[id]/route.ts`, `app/api/budget/copy-last-month/route.ts`
**Description:** `specs/security.md` requires "any read/write of financial data" to be audited. `coverFromCategory` and `PUT /api/budget` audited, but `upsertBudgets`, `deleteBudget`, `setCategoryTarget`, `removeCategoryTarget`, `toggleBudgetRollover` (web) and the `PATCH/DELETE /api/budget/[id]` + `POST /api/budget/copy-last-month` mirrors did not.
**Fix applied:** `auditAction` calls added at every success point (one row per user action, not per item). New typed actions: `budget.delete`, `budget.copy_last_month`, `budget.target_set`, `budget.target_removed`, `budget.rollover_toggled`; new resource types `category_target`, `notification_preferences`. (`copyLastMonthBudget` on web reuses `upsertBudgets` and inherits its `budget.upsert` row.)

### M-2. Settings writes missing audit-log entries
**File(s):** `app/api/categories/[categoryId]/tax-line/route.ts`, `app/api/notifications/preferences/route.ts`
**Description:** Tax-line assignment (financial/tax data) and notification-preference updates ("settings changes" per the spec's audit list) wrote to D1 with no audit entry. These routes are the single seam (no web Server Action counterpart).
**Fix applied:** `category.tax_line_set` and `settings.notification_preferences_updated` audit calls added. The tax-line route also gained `.uuid()` validation on its `categoryId` route param (was only checked for truthiness; category ids are always `crypto.randomUUID()`).

### M-3. No rate limit on the method-change endpoint
**File(s):** `app/api/budget-method/change/route.ts`
**Description:** Each change archives a setup, appends history, optionally emails the coach — unbounded churn was possible.
**Fix applied:** `rateLimit("method-change:<userId>", 5/hour)` with a 429 + `Retry-After` via the shared `rateLimited()` helper, after the owner guard and before any reads.

### M-4. Method-dashboard transaction categorization was not optimistic (web)
**File(s):** `components/dashboard/zero-based/ZeroBasedDashboard.tsx`, `fifty-thirty-twenty/FiftyThirtyTwentyDashboard.tsx`, `custom/CustomDashboard.tsx`, `envelope/EnvelopeDashboard.tsx`
**Description:** Assigning a transaction to a category/bucket/envelope disabled the select and waited for a POST + full summary reload before any visual change (Gap 14 §4.1).
**Fix applied:** All four dashboards now apply the assignment to local state immediately (move out of "needs a category", adjust the target bucket's spent/remaining/count, flip the pill to `source: "manual"`), reconcile with `load(true)` on success, and restore the snapshot + show an inline `role="alert"` error on failure. PYF's flag toggle was already optimistic on both platforms; mobile mappings already use React Query `onMutate`.

### M-5 (open). ~40 API routes have no top-level try/catch
**Severity:** Medium → effectively Low given the backstop
**Description:** Routes such as `app/api/devices/*`, `app/api/goals/[goalId]/contribute`, several dismiss/beacon endpoints rely on Next's default 500 for unexpected throws. `instrumentation.ts#onRequestError` logs + forwards every such error to Sentry, so nothing is silently lost — but the response body is not the pinned `{ error, code? }` JSON shape.
**Recommendation:** Convert incrementally as routes are touched, consistent with the existing documented apiError migration policy (CLAUDE.md "convert as you touch them"). Do not mass-rewrite.

---

## Low issues

### L-1. Cancelled-setup filter missing in two diagnostic/eligibility reads (fixed/accepted)
**File(s):** `app/api/custom/summary/route.ts` (fixed), `src/workers/cron/cost-alerts.ts` (accepted)
**Description:** The custom-summary 404 diagnostic branch read `budget_setup` without `cancelled_at IS NULL`, so a cancelled custom user could trip the "data integrity" Sentry alert (false positive — a cancelled user's missing summary is expected). **Fixed.** The cost-alerts cron's `EXISTS (… archived_at IS NULL)` candidate scan can count cancelled users; impact is a slightly inflated cost-alert denominator — left as-is, noted here. Every user-facing read has both filters; `archived_at`-only reads in `method-change.ts` / `initialize` / `change` / setup upserts are the documented slot-management exception.

### L-2. CLAUDE.md said "all five methods ship live" (fixed)
**File(s):** `CLAUDE.md`
**Description:** Stale after Sprint 7 added Envelope (sixth method). Fixed to "all six". The Sprint 7 envelope rules section already existed.

### L-3. Direct `parseMethodData` unit tests are indirect (open)
**Description:** All six per-method `parse*MethodData` helpers use `safeParse` with safe fallbacks and are exercised through `status.test.ts` / `custom.test.ts` / restore tests, but have no dedicated test file enumerating invalid-JSON / wrong-shape / null cases.
**Recommendation:** Add `__tests__/lib/budget-methods/method-data-parsers.test.ts` in a future change.

### L-4. `method_data` / `monthly_income_cents` stored plaintext (accepted, documented)
**Description:** Gap 14 §2.5 suggests encrypting income values in `method_data`. The codebase's deliberate encryption boundary is credentials + free-text (Plaid tokens/cursors, account masks, session-note content); **all** financial aggregates (transactions, budgets, balances) are plaintext columns relied on by SQL aggregation, with D1 at-rest encryption underneath. Encrypting only `method_data` would be inconsistent and break SQL readers.
**Recommendation:** No change. If field-level encryption of financial aggregates is ever required, it must be a whole-product decision, not a per-column patch.

### L-5. `setCategoryTarget` accepts non-UUID category ids (accepted)
**Description:** Uses `z.string().min(1).max(64)` (historical permissiveness) while ids are UUIDs in practice; the value is parameterized and scope-checked, so there is no injection or cross-tenant risk.

### L-6. Device register/unregister and webhook routes write without audit entries (accepted)
**Description:** Push-token registration and signature-verified webhook ingestion are system/infrastructure writes, not user financial/settings actions; auditing them would add noise without security value. Documented as the convention boundary.

---

## Open items (not fixed in this session)

1. **M-5** — incremental try/catch + `apiError` conversion of legacy routes (see above).
2. **L-3** — dedicated method-data parser tests.
3. **KV caching of `resolveClientBudgetMethod` / `getBudgetOwnerId` deliberately NOT added** (Gap 14 §3.1). They are 2–3 indexed D1 point lookups; production profiling shows the worker is CPU-bound, not D1-bound, and a cache would add a stale-method invalidation surface across method change, coach override, household membership, cancellation, and restore. Revisit only if D1 read volume becomes a measured problem.
4. **Mobile responses are compile-time typed, not runtime-Zod-parsed** (Gap 14 §6.1) — deliberate architecture: `schemas/api/responses.ts` is the single source of truth (server `satisfies`, mobile `import type`; no zod in the RN bundle), with the standing rule that new aggregate fields are `.optional()` + UI-guarded so older app builds degrade instead of crashing. No change.

---

## Verified clean (no issues found)

- **SELECT \*:** zero in TypeScript/runtime SQL (only inside historical copy-table migrations, standard SQLite table-rebuild practice).
- **OFFSET pagination:** zero — cursor/keyset everywhere (guarded by an existing test).
- **Active-setup filter:** every user-visible `budget_setup` read carries `archived_at IS NULL AND cancelled_at IS NULL` (see L-1 for the two non-user-facing exceptions found).
- **Indexes:** all 20+ method-build tables verified covered — see `src/db/migrations/0096_audit_indexes.sql` for the full table-by-table record. **No missing indexes.**
- **Atomicity:** method change, restore, cancellation lifecycle, and setup upserts all use `db.batch()` for multi-statement writes (cross-DB audit rows are documented best-effort follow-ups).
- **Auth coverage:** every non-public `/api/*` route authenticates (`getApiUser` / wrappers); the unauthenticated set is exactly webhooks (signature-verified), `jobs/*` (`JOBS_TRIGGER_SECRET` bearer), health (token), beacons, public funds search, vapid key, mobile version gate, and the R2 proxy (allow-listed to `avatars/`/`coach-avatars/` prefixes only).
- **Coach–client isolation:** all 26 `app/api/coach/clients/[clientId]/**` routes call `assertCoachAccess` before touching data; client-data access is read-only and logged to `coach_access_log`.
- **Household enforcement:** owner-only writes guarded server-side by `requireBudgetOwner` (403 `owner_only`) across onboarding/settings/method routes; partner categorize-writes persist under the owner via `getBudgetOwnerId`.
- **Zod input validation:** all body-parsing routes validate (the two non-Zod readers — `onboarding/complete`'s single boolean and the `vitals` beacon — use safe manual narrowing).
- **Rate limiting:** present on Plaid link/refresh, invites (admin/coach/household), nudges, messages, AI endpoints (ask, session-brief, first-insight, searches), subscribe; session-prep is additionally cost-bounded by its 4h KV cache. Method change added this session (M-3).
- **Turnstile:** login/signup, coach application (`/coaches/apply`), subscribe — all unauthenticated forms covered; authenticated forms correctly rely on session + rate limits.
- **Encryption:** Plaid access tokens/cursors, account masks, and session-note content encrypted via `lib/encryption.ts` domains (see L-4 for the documented boundary).
- **AI Gateway:** every `env.AI.run` call site passes `aiRunGatewayOpts` (per-surface cache TTLs documented in `specs/ai-features.md`).
- **N+1:** the highest-risk path (coach roster) batches per-chunk (`user_id IN (…)` ≤ 90 binds) across plaid/budget/spend/activity/notes lookups; no fetch-then-filter patterns found against ledger/audit tables.
- **Bundle splitting:** the dashboard is an RSC page; only the rendered method's client chunk is fetched by the browser (React Server Components reference client chunks via the RSC payload), so per-method `next/dynamic` is unnecessary.
- **Plaid balances:** never fetched live on page load — webhook-driven cache + explicit rate-limited `/api/plaid/refresh-balance` only.
- **Mobile parity:** all six methods present in mobile onboarding (`mobile/app/onboarding/*`), dashboard sections (`mobile/components/method-dashboard/*`), settings (budget-method change flow, budget-targets, household, notifications), PYF flag action, restore-offer + welcome-back interstitials.
- **method_data parsing:** per-method `safeParse` helpers exist for all six methods (`lib/budget-methods/setup.ts`); the one raw `JSON.parse` (restore's gap-review stamp) is a deliberate opaque pass-through with try/catch.
- **Critical-path tests:** resolve, household owner resolution, snapshot validation, method change/restore, cancellation lifecycle, percentages, envelope roll, PYF status — all covered (50 suites in the related areas; full suite 247 passing).
- **Queue/worker error handling:** every consumer queue has `max_retries: 3` + `dead_letter_queue: compound-dlq`; DLQ batches are persisted (production-audit M-1 fix still intact).
- **Methodology-neutral language:** zero occurrences of "Plan Ahead Method" in client-facing code; all user-facing method names come from `BUDGET_METHOD_INFO` (web/shared) and `mobile/constants/budgetMethods.ts`.
- **Legal docs:** privacy + terms last updated 2026-06-11 and already cover budget-method data, method-change history, household data, AI processing (incl. "Workers AI does not retain your data between calls"), and retention. The policy promises **life-of-account** retention with archive-on-method-change — which matches the implementation exactly (cancellation stamps, never deletes; 12 months is the restore window, not a purge schedule). The Gap-14 prompt's assumed "12-month post-cancellation purge" promise does not exist in this product's policy, so no purge job is required.
- **Feature-flag cleanup:** no `isFeatureEnabled` budget-method calls remain (one explanatory comment only).
- **Onboarding redirects:** all method-aware via `resolveClientBudgetMethod`; the `/app/onboarding/plan-ahead` redirects found are correct conditional cross-method bounces, not hardcoded defaults.
- **Hygiene:** zero `console.log` in production paths (the `lib/log.ts` structured logger is the sanctioned sink; two `console.warn` inside it are its own documented fallback), zero `@ts-ignore`/`@ts-expect-error`, `tsc --noEmit` zero errors, ESLint zero errors.

## Migration added

`src/db/migrations/0096_audit_indexes.sql` — **no new indexes needed**; the file records the table-by-table verification (with an idempotent no-op statement so the migrate runner is satisfied). Repo numbering/`-- Apply to:` convention used instead of the prompt's `migrations/0022` path.

## Verification

- `npx tsc --noEmit` — clean
- `npx eslint <all touched files>` — clean
- `npx jest` — 247 suites / 2654 tests passed (1 suite, 13 tests skipped — pre-existing)
- `npx next build` — clean
