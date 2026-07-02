# Production-Readiness Audit — 2026-07-01

> ## Resolution status — 2026-07-01 (same day)
>
> **Every finding below was resolved on 2026-07-01** in a single remediation
> pass (code + tests + specs/docs/compliance in the same change, per the repo
> rule). Per finding, in audit order:
>
> - **BILL-1/2/3** — cancel individually guarded (notify/email/audit always
>   fire, truthful copy + `cancelSucceeded` on the audit row, email template
>   variant, `supersede_cancel_failed` Sentry fingerprint); webhook dedup is
>   status-aware (`failed`/`received` reprocess in place, `dead_letter` acks +
>   alerts); coach checkout returns stable `billing_unconfigured`.
> - **COACH-1 / WORK-1** — KV advisory run-lock (`lock:coach-recurring-invoices`,
>   600 s TTL, fail-open) + orphan-draft RESUME (a due series retries sending its
>   unsent draft instead of cloning; `resumed` counter) + per-coach Pro-gate
>   memoized inside the generator.
> - **PLAID-1/2** — disconnect uses `decryptStoredPlaidAccessToken`; dead
>   `error-classifier` module deleted.
> - **AUTH-1/2, LIFE-4** — `/coach/*` + coach admin-bypass require full
>   `isPlatformAdmin`; absolute session cap anchored to the JWT's earliest `amr`
>   timestamp (cookie deletion can't reset it; also fixed a latent bug where the
>   refreshed cookie was dropped on the common path); `/admin` fails CLOSED on
>   the email half, `ADMIN_EMAIL` now hard-required in prod (`schemas/env.ts`).
> - **BUD-1/2/3/4** — dashboard runs the income overlay (PYF hero can't
>   contradict its alert); roster read filters `deleted_at`; batch
>   `handleBucketRemap` kills the N+1; the `budget_method` raw-read invariant
>   narrowed to routing/gating in the specs.
> - **TXN-1…9** — pairing helpers own the cache bust; REST bulk delete busts;
>   CSV formula-injection neutralized in both emitters; import uses the
>   canonical rule matcher; split-sum enforced (`splits_sum_mismatch`);
>   `ensureSystemCategories` busts the category cache; apply-rules scan bounded;
>   account/category ownership validated on create/import (web action AND the
>   REST mirror — codes `account_not_found`/`category_not_found`); dead
>   single-row mutation helpers deleted.
> - **AI-1/2/3** — deletion purges Vectorize embeddings (ids collected pre-wipe);
>   behavioral tenant-boundary tests for `lib/ai/embeddings.ts`;
>   `generateHealthNarrative` self-checks opt-out.
> - **NOTIF-1…6** — meeting-cadence brief guarded (stamps + skips on dev);
>   `sendSummaryEmail` deleted (zero callers); `coach_invoice` dedupeId per
>   invoice; dedupe-race fanout gated on `meta.changes`; suppressed-path log key
>   redactable; `coach_invoice` explicitly always-on in the preference gate.
> - **LIFE-1 (Critical)** — new PRIVATE bucket `compound-private` (`R2_PRIVATE`
>   on both workers); reports/exports/every cold archive write there via
>   fail-loud `requirePrivateR2()` (lib/r2-private.ts); all reads probe
>   private-first with legacy fallback; deletion sweeps BOTH buckets; audit-log
>   archive falls back to private, never public. **Deploy prerequisite:** create
>   `compound-private` + `compound-private-dev`, then migrate + delete the
>   non-avatar prefixes (`reports/`, `exports/`, `archives/`) out of
>   `compound-files`. Live reachability of assets.makeitcompound.com couldn't be
>   confirmed from CLI (Cloudflare bot challenge) — verify from a browser; the
>   segregation removes the exposure class regardless.
> - **LIFE-2/3/5/6/7** — durable `deletion-pending:<userId>` KV tombstone
>   (must-succeed put before the wipe; hourly drain re-dispatches stale ones with
>   a Sentry alert); coach deletion lapses sponsored seats + re-creates
>   client-anchored grace markers so the 14-day grace survives the FK cascade;
>   Paddle PII registered as `retained` with rationale; admin orphan
>   revoke/dismiss step-up gated; the deleted user's own KV entries busted.
> - **WORK-2…7** — monthly-report email recovery via `notification_log` marker;
>   `withTimeout` on Yahoo/FMP (10 s), Browser-Rendering PDF (30 s), CF-API
>   D1-size checks (10 s); home-value refresh stamps every attempted row (no
>   starvation); sanity client exports `{fetch}` and retries only network/5xx;
>   email-queue unknown type skips instead of DLQ.
> - **PARITY-1/2/3/4/5** — transfer-pair REST mirrors + mobile
>   `SuggestedTransfersCard`; planned-events POST/DELETE mirrors + mobile sheet
>   (web action refactored onto the shared `lib/mutations/planned-events.ts`);
>   mirror-map rows added (incl. assignments/homework); the retirement-holdings
>   gap row restated as a real rationale; `formatMoney` consolidated onto
>   `packages/shared/utils/currency.ts`.
> - **API-1(+a,b)** — invite-resend re-read coach-scoped (cross-tenant test
>   added); portal route gains the approved-coach gate + 401; invite POST uses
>   `error.issues`.
> - **TEST-1** — real-SQL harness on `node:sqlite` (`__tests__/harness/`):
>   D1-shaped adapter + migration runner applying all migrations per database,
>   plus real-SQL regression tests (incl. the API-1 IDOR shape) and load-bearing
>   schema assertions. Conventions tests added: prod-guard grep (caught + we
>   fixed a REAL additional gap — the Web-Push fan-out lacked
>   `suppressOutboundMessaging`; now guarded in `fanoutWebPush` + `maybeWebPush`)
>   and tracked-markdown-reference checking (caught + fixed a dangling
>   `docs/ai-usage.md` link). Encryption V1→V2 rotation round-trip test added.
> - **SPEC-1** — the five untracked files are staged; all spec omissions patched
>   (`payments_not_on_plan` rows, notification types, coach-payments spec
>   cross-refs, "when built" language dropped).
>
> **Follow-ups discovered during remediation — ALL RESOLVED later the same day
> (2026-07-01, second pass):**
> 1. ~~Plaid webhook short-circuits on `isDuplicate` alone~~ — **fixed**: now
>    status-aware like the Paddle route (`failed`/`received` re-enqueue,
>    `dead_letter` acks + Sentry-alerts, unknown status keeps the conservative
>    short-circuit); pinned by 6 new webhook tests.
> 2. ~~Archived-transaction vectors accrue outside any purge path~~ — **fixed**
>    both ways: `archiveOneUserMonth` purges each row's vector before deleting
>    the row (best-effort, never stalls retention), and deletion's embedding
>    purge additionally sweeps ids out of the user's existing
>    `archives/transactions/` objects for pre-fix vectors.
> 3. ~~Sponsored-client deletion skips `syncSeatOverage`~~ — **fixed**:
>    `deleteUserD1Rows` captures sponsoring coach ids pre-wipe and re-syncs each
>    coach's overage after the cascade (best-effort, revoke-flow stance).
> 4. ~~`/api/auth/ping` never refreshes `mic-activity`~~ — **fixed**: the route
>    refreshes the cookie itself (valid → slide `last_active` preserving
>    `issued`; expired/over-cap/tampered → 401 and IdleWatcher now logs the tab
>    out on 401 instead of silently resetting its client timer).
> 5. ~~Migrations 0054/0056 headers say compound-notifs~~ — **fixed
>    deliberately**: verified via PRAGMA on prod AND dev that compound-core
>    already carries every column, backfilled both filenames into core's
>    `schema_migrations` on prod + dev (`INSERT OR IGNORE`, verified), THEN
>    corrected the headers to `compound-core`. The harness now pins the FIXED
>    state (headers + routing) instead of tolerating the bug.
> 6. ~~Migration 0019 INSERTs into never-created `feature_flags`~~ — **fixed**:
>    the dead INSERT is commented out in place (file kept for
>    `schema_migrations` history; now a deliberate no-op) and the harness
>    orphaned-statement allowlist is empty again.
> 7. ~~Forecast weekly delete passes synthetic `id#N`~~ — **fixed**: the client
>    strips the occurrence suffix before calling `deletePlannedEvent` (deleting
>    any occurrence deletes the series — there is no per-occurrence storage).
> 8. ~~`plaid_item_errors` orphan table~~ — **dropped**: migration 0116
>    (compound-audit) + removed from the schema snapshot, the retention sweep,
>    and every architecture doc.
>
> Still genuinely outstanding (environment, not code): `mobile npx expo export`
> fails in this dev environment on a nested react-native codegen artifact
> (mobile tsc + all vitest suites pass) — re-run on the normal build machine
> before the next store build.

**Scope:** Full domain-by-domain audit of the web app (`app/`, `lib/`), the consumer
worker (`src/workers/`), the mobile REST surface, and the six D1 databases — audited
against the **current working tree** (which carries the uncommitted coach-payments v1
change plus billing/notifications/reports edits). Covers security, production
readiness, performance, code reuse, test coverage, web↔mobile parity, and spec/doc
drift.

**Method:** 12 parallel domain auditors, each instructed to verify a suspected bug by
reading the call site and any wrapper before flagging it (verification notes are
inline per finding). The highest-severity items (Paddle webhook flow, R2 exposure)
were re-verified by hand for this document — one agent-reported **Critical was
downgraded to High** after reading the actual control flow (see BILL-1).

**How to read severity:**
- **Critical** — exploitable data exposure or money/data loss with a realistic trigger; fix before any further prod deploy.
- **High** — security/correctness bug with a concrete trigger and material user impact; fix before launch.
- **Medium** — real bug, narrower blast radius or requires an uncommon state.
- **Low** — hardening, hygiene, latent footgun.

> This document is distinct from the "Pre-Deployment Checklist" already in
> `CLAUDE.md` — it lists what that checklist is **missing**. Items already covered
> there (secrets on both workers, `npm audit`, migrations applied, etc.) are not
> repeated.

---

## 1. Executive summary

The codebase is, on the whole, **unusually disciplined**: authz uses bound params and
per-resource ownership checks almost everywhere, the billing HMAC verification and
Plaid webhook verification both fail closed, the env schema `superRefine` backstops
the documented fail-open secrets in prod, and the recent coach-payments v1 feature
follows the web↔mobile mirror contract end-to-end. Most domains came back clean or
near-clean.

The exposure that matters clusters into a few **cross-cutting themes**, not scattered
one-off bugs:

1. **One public R2 bucket holds both avatars and financial documents** (reports,
   GDPR exports, transaction archives) under UUID-deterministic keys — the single
   most serious finding. *(LIFE-1)*
2. **`suppressOutboundMessaging()` is bypassed by two direct-`fetch` senders**, so a
   deployed **dev** worker can email real users real financial data. *(NOTIF-1)*
3. **Cache-invalidation and idempotency gaps** in the newest write paths: transfer
   pairing never busts dashboard caches (wrong money for ≤6h), and the recurring
   invoice generator can double-bill during any send outage. *(TXN-1, COACH-1/WORK-1)*
4. **Account deletion is incomplete**: Vectorize embeddings are a no-op purge,
   sponsored seats hard-cascade past their grace lifecycle, and a partial workflow
   failure leaves an unrecoverable half-deleted account. *(AI-1, LIFE-2, LIFE-3)*
5. **The test suite cannot catch SQL/schema bugs** — every D1 call is mocked with
   canned rows; the 118 migrations are never executed against a real engine. *(TEST-1)*
6. **Spec/commit atomicity**: five feature files are untracked and specs lag the
   working-tree behavior — a violation of the repo's own "specs ship with code" rule,
   and a build-break risk if the commit omits them. *(SPEC-1)*

### Must-fix-before-deploy (the top 10)

Ranked across all domains; see the linked finding for detail and fix.

| # | Sev | Finding | One-line |
|---|-----|---------|----------|
| 1 | **Critical** | [LIFE-1](#life-1) | Financial reports/exports/archives share the **public** R2 bucket under UUID-guessable keys. |
| 2 | **High** | [NOTIF-1](#notif-1) | Pre-session-brief cron emails real coaches from the **dev** worker (prod-guard bypass). |
| 3 | **High** | [BILL-1](#bill-1) | Refund-succeeds-then-cancel-throws loses the coach's cancel + notify + audit, no retry. |
| 4 | **High** | [TXN-1](#txn-1) | Transfer-pairing actions never bust dashboard caches → wrong cash-flow for ≤6h. |
| 5 | **High** | [AI-1](#ai-1) | Account deletion's Vectorize embedding purge is a hard-coded no-op — deleted users' data stays queryable. |
| 6 | **High** | [WORK-1 / COACH-1](#work-1) | Recurring invoice generator double-bills a series during any send/notify outage. |
| 7 | **High** | [LIFE-2](#life-2) | Partial deletion-workflow failure leaves an unrecoverable half-deleted account (auth identity survives). |
| 8 | **High** | [PARITY-1](#parity-1) | Transfer-pair review has no REST mirror/mobile surface → mobile-only users' transfers stay counted as spend. |
| 9 | **High** | [API-1](#api-1) | Coach invite-resend re-queries the invitation without `coach_id` scoping (IDOR → other coaches' client emails). |
| 10 | **Medium→High** | [TEST-1](#test-1) + [SPEC-1](#spec-1) | No real-SQL test harness (schema bugs invisible) **and** 5 untracked feature files risk a broken commit. |

Honorable mentions that nearly made the list: **CSV formula injection** in exports
(TXN-3), the **`/coach/*` admin-bypass on bare `role`** (AUTH-1), the **missing
timeouts** on Yahoo/FMP/Browser-Rendering (WORK-3), and the **`/admin` middleware
gate failing open when `ADMIN_EMAIL` is unset** (LIFE-4).

---

## 2. Findings by domain

### 2.1 Billing / Paddle

<a id="bill-1"></a>**BILL-1 — High — Refund-then-cancel partial failure loses the cancel, notify, and audit with no retry.**
`app/api/webhooks/paddle/route.ts:640-665`.
In `supersedeConsumerSubForCoach`, the refund is guarded (640-645) but
`cancelImmediately(ref)` at line 646 is not. If the refund succeeds (money moved) and
`cancelImmediately` then throws, control unwinds to the caller's `.catch` at line 768,
**skipping** the `notify` (650), the queued `subscription_superseded` email (665), and
the audit write. Result: the coach is refunded, their redundant personal consumer sub
may still be **live at Paddle**, and there is no notification, no audit trail, and —
because the webhook still returns 200 and the event is marked *processed* — no retry.
**Fix:** wrap `cancelImmediately` in its own try/catch so the notify/email/audit still
fire on cancel failure; log the cancel failure distinctly (Sentry — money moved but the
sub is still live) for manual reconciliation.
*Verification/correction:* An auditor first rated this **Critical**, claiming the throw
propagates to `markEventFailed`/500 and poisons dedup. Reading the call site
(route.ts:768 wraps the call in `.catch`) shows it does **not** fail the webhook —
correcting the severity to High. Confirmed by reading lines 636-665 and 758-771.

<a id="bill-2"></a>**BILL-2 — Medium — Webhook dedup treats a `failed` event as a permanent duplicate.**
`app/api/webhooks/paddle/route.ts:848-851` + `lib/queue/webhook-events.ts:29-73`.
`recordWebhookEvent` returns `existingStatus` on conflict, but the route short-circuits
on `record.isDuplicate` alone (line 848) and ignores the status. An event that genuinely
failed the **outer** handler (marked `failed` at route.ts:959) can never be reprocessed
on a Paddle retry — it returns `{duplicate:true}` and the handler never re-runs.
**Fix:** only short-circuit when `existingStatus === 'processed'`; route `failed`/
`dead_letter` rows to a reprocess path or a distinct alert. Confirmed by reading the
`ON CONFLICT DO NOTHING` insert and the route's duplicate branch.

<a id="bill-3"></a>**BILL-3 — Medium — Coach checkout leaks internal config-error strings to the client.**
`app/api/coach/billing/checkout/route.ts:58`, `lib/coach/billing.ts:98`.
An unset `PADDLE_COACH_*_PRICE_ID` returns `{"error":"Missing price id for coach plan
\"pro\""}` verbatim to any authenticated coach — an internal detail, inconsistent with
the consumer checkout route's clean `billing_unconfigured` code. **Fix:** return a stable
`billing_unconfigured` code + generic message; log the specific var server-side only.

**Verified clean (billing):** HMAC verification is timing-safe with a 5-min replay
window and fails closed when the secret is unset; `paddleApi()` applies a 10s timeout and
retries only idempotent GETs (never mutating POST/PATCH — no double-charge/cancel);
`classifyPaddlePrice` falls through to `unknown` safely when price IDs are unset; the
single-writer invariant holds (the only other writers touch `billing_customer_ref` or are
a documented vestigial no-op); `refundProratedRemainder` idempotency is well tested.

### 2.2 Coach platform & payments (working-tree v1)

<a id="coach-1"></a>**COACH-1 — High (with WORK-1) — Recurring-invoice generator has no cross-run lock and re-clones on send failure.**
`lib/coach/payments-recurring.ts:92-180`, `lib/mutations/coach-payments.ts:368-389`.
Two independent failure modes converge: (a) the series anchor is
`MAX(issued_at) WHERE issued_at IS NOT NULL`, but `dbIssueCoachInvoice` creates the clone
as a **draft with NULL `issued_at`** (stamped only by `dbSendCoachInvoice`, whose error is
swallowed) — so during any notify/email outage the orphan draft is invisible to the anchor
and the next daily run clones **another** invoice, one per day until a send succeeds; and
(b) there is no advisory lock, so two overlapping runs (cron double-fire or a manual
`/api/jobs/recurring-invoices` trigger) both see the same series as due and both issue.
**Fix:** anchor on `MAX(COALESCE(issued_at, created_at))` per series (or re-send the
existing orphan draft rather than re-cloning), **and** take a short-TTL KV lock at the top
of `runRecurringInvoiceGenerator` (or add a unique index on
`(coach_id, client_user_id, service_id, issued-date-bucket)`). Both angles were found
independently by the coach and workers auditors.

**Verified clean (coach payments):** every invoice mutation is coach-scoped with bound
params (`WHERE id=? AND coach_id=?`); the client invoice view is IDOR-safe
(`dbGetClientInvoice(user.id, invoiceId)`); the feature gate (`coachPaymentsFeatureEnabled`
+ `coachCanUsePayments`) is enforced at the page, all three create/send Server Actions, all
three REST routes, and the recurring cron — while read/mark-paid/void are correctly ungated;
the state machine re-checks status inside the `UPDATE ... WHERE status IN (...)` clause
(atomic, no TOCTOU); money math is integer cents snapshotted at issue time; issue/send/
paid/void are all audit-logged. This is the model feature for the mirror contract.

### 2.3 Plaid

<a id="plaid-1"></a>**PLAID-1 — Medium — Disconnect route hand-rolls token decryption; breaks silently after a key rotation.**
`app/api/plaid/items/[itemId]/disconnect/route.ts:50-54`.
Instead of the centralized `decryptStoredPlaidAccessToken`, the route only checks
`raw.startsWith("enc:v1:")`; a token re-encrypted under a rotated key (`enc:v2:…`) falls
through to `Buffer.from(raw,"hex")`, which truncates at the first non-hex `:` and hands
garbage to the decryptor. Post-rotation, Plaid-side revocation silently fails every time
(`plaidRevoked:false`) and the item stays billed at Plaid with nothing retrying it.
Latent today (no rotation has happened). **Fix:** call
`decryptStoredPlaidAccessToken(item.access_token_encrypted)` — the documented single
source of truth that handles any `enc:v<N>:` prefix.

<a id="plaid-2"></a>**PLAID-2 — Low — Dead code: `lib/plaid/error-classifier.ts`.**
A fully-built, tested parallel error-classification module with **zero** production call
sites (the live path is `classifyPlaidError` in `lib/plaid.ts`). Confusing and a magnet
for a future "fix" in the wrong file. **Fix:** wire it in or delete it.

**Verified clean (Plaid):** webhook verification fetches the JWK, verifies the JWT with a
5-min max-age, and cross-checks `request_body_sha256` against the actual body (replay-safe),
failing closed on any deployed worker; idempotency via `webhook_events` UNIQUE precedes
state mutation; all `/api/plaid/*` routes check `item.user_id === user.id` (404 on mismatch,
anti-enumeration); the three cost gates (`PLAID_RECURRING_ENABLED` choke point,
`PLAID_INVESTMENTS_ENABLED` + Plus double-gate, `PLAID_MAX_HOUSEHOLD_ACCOUNTS` cap +
`household_duplicate` soft-block) are all enforced before the billable call; sync batches
its D1 writes and persists the cursor per page (resumable, upsert-idempotent). One untested
handler: `ITEM/LOGIN_REPAIRED` (`handleLoginRepaired`).

### 2.4 Auth / sessions / security

<a id="auth-1"></a>**AUTH-1 — Low/Medium — `/coach/*` and coach admin-bypass accept bare `role='admin'` without the `ADMIN_EMAIL` match.**
`middleware.ts:948`, `lib/coach/access.ts:50`.
Only `/admin/*` requires the email match; the coach portal and `assertCoachAccess`
admin-bypass grant on `role==='admin'` alone. Any account whose `profiles.role` is
`admin` but whose email ≠ `ADMIN_EMAIL` could read any client's financials via
`/coach/clients/[id]`. Defense-in-depth rather than a live hole (no code path writes
`role='admin'`; it is set out-of-band). **Fix:** have both paths call
`isPlatformAdmin(user, env)` (role **and** email), which already exists.

<a id="auth-2"></a>**AUTH-2 — Low — Deleting the `mic-activity` cookie resets the 12h absolute + idle session caps.**
`lib/session-timeout.ts:81-83`, `middleware.ts:483-541`.
A missing cookie returns `reason:"missing"` and mints a **fresh** cookie with a new
`issued` timestamp instead of redirecting, so a local attacker at an unlocked machine
clears one HttpOnly cookie and resets both clocks while the Supabase session is still
valid (defeats the SOC2 CC6.1 hard ceiling). Requires local/devtools access. **Fix:**
derive `issued` from the Supabase session `iat`/`session_id`, or treat "missing cookie on
an established session" as re-auth.

**Verified clean (auth/security):** the documented fail-open secrets
(`SESSION_TIMEOUT_SECRET`, `TURNSTILE_SECRET_KEY`, `HEALTH_CHECK_SECRET`) are all
hard-required in prod via `schemas/env.ts` superRefine, and `STEP_UP_SECRET` falls back to
the required one; step-up MFA is enforced on **all** documented destructive actions (account
delete, data export, session revoke single/all, MFA removal, recovery-code regen, password
set) with user-bound cookie **and** bearer proofs; AES-256-GCM uses a fresh random IV per
encrypt with version-tagged rotation and fails closed in prod; HMAC/cookie/token compares
are constant-time; account-takeover endpoints all use the KV-backed rate limiter; the audit
hash-chain is append-only with external R2 anchoring and an exact-pair GDPR-break registry;
**every** write to a cached profile column calls `invalidateProfileCache` (all sites checked);
CSP uses a per-request nonce with `strict-dynamic` and no `unsafe-inline` in `script-src`.

### 2.5 Budget methods & budgets/goals/debts

<a id="bud-1"></a>**BUD-1 — Medium — The `/app` dashboard bypasses the income overlay; the PYF hero can contradict its own alert.**
`app/(app)/app/page.tsx:148-151, 411-416, 628-631`.
The dashboard reads `budget_setup` with raw SQL instead of `dbGetBudgetSetup`, skipping
`applyProfileTakeHome`. For a profile-synced household, `/app/budget` and the threshold-alert
push show the recomputed available-to-spend while the `/app` PYF hero and Plan-Ahead band show
the stale stored values — the same component showing two different incomes, and an alert that
can contradict the hero it deep-links to. **Fix:** fetch via
`dbGetBudgetSetup(env.DB_CORE, budgetView.budgetOwnerId)` (or run the overlay over the raw row).

<a id="bud-2"></a>**BUD-2 — Medium — Coach roster zero-based read misses `deleted_at IS NULL`.**
`lib/budget-methods/coach-summary.ts:175-183`.
Every other `zero_based_categories` read filters soft-deletes; this batched roster read does
not, so after a client soft-deletes a category the coach card counts it (with $0 spend, since
the spend join excludes it), skewing category counts, over-budget counts, and the mini-bars.
**Fix:** add `AND deleted_at IS NULL` at line 179.

<a id="bud-3"></a>**BUD-3 — Low (perf) — N+1 in zero-based delete-with-remap.**
`app/api/settings/budget/zero-based/categories/[categoryId]/route.ts:157-164` +
`lib/budget-methods/target-links.ts:447-489`. `handleBucketMappingChange` runs per remapped
transaction in a serial loop; because `priorBucketId` is always set here the no-links early-out
never fires, so deleting a category with ~100 current-month txns issues several hundred
sequential D1 round-trips. **Fix:** check for active links once up front and skip the loop, or
batch the reverse/apply like the lazy pass already does.

**Verified clean (budget methods):** threshold-alert math mirrors the budget page
(`budgetSpendExclusionClause`, `amount_cents + rollover_cents`, strict `ratio>1`, PYF pace
exception, dedup keys); AI mapping confidence thresholds (0.7, 0.8 custom) and abstain→rules→
links→AI order are correct; mapping rows are stamped under the transaction owner (writerId
threading, test-pinned); `requireBudgetOwner` guards all 34 method-defining write routes (403
`owner_only`); active-setup queries filter **both** `archived_at` and `cancelled_at` (the
`archived_at`-only sites are documented slot-management writes); no `DELETE FROM budget_setup`
anywhere and structure-reconcile-by-name closes the 2026-06-22 orphaned-rules incident class;
envelope carry is never clamped/stored and there's no roll cron. *Spec nuance:* the absolute
"only `resolveClientBudgetMethod` reads `budget_setup.budget_method`" rule is deliberately
violated by display surfaces (by design, per the spec's own edge case) — narrow the invariant
to routing/gating in the spec + CLAUDE.md (BUD-4, Low).

### 2.6 Transactions / categorization

<a id="txn-1"></a>**TXN-1 — High — Transfer-pairing Server Actions never bust transaction-derived caches.**
`app/(app)/app/transactions/transfer-actions.ts:25-128` (all four actions), via
`lib/transfers/pairing.ts`.
`confirmPair`/`unlinkPair`/`markAsTransferManual` all `UPDATE transactions SET category_id`
(into/out of the transfer-exclusion set) but only `revalidatePath` — none call
`invalidateRecurringCaches`. Confirming a $2,000 transfer moves it out of spending, but the
KV-cached dashboard cash-flow / prior-3-month aggregates (6h TTL) and recurring caches keep
counting it as spending for up to 6 hours — visibly wrong money, the exact class the
invalidation contract exists to prevent. **Fix:** `await invalidateRecurringCaches(user.id,
env)` in the three mutating actions (reject touches only `transfer_pairs`, no bust needed).
Verified: every other txn-write path (manual CRUD, splits, bulk, import, Plaid sync) calls it;
these are the only Server-Action gap.

<a id="txn-2"></a>**TXN-2 — Medium — REST bulk delete skips `invalidateRecurringCaches`.**
`app/api/transactions/bulk/route.ts:101-109` (`op:"delete"`). The `categorize` and `exclude`
branches bust; delete does not — a mobile-vs-web parity divergence (the web `bulkDeleteTransactions`
does bust). **Fix:** add the bust after `dbBulkDelete`.

<a id="txn-3"></a>**TXN-3 — Medium — CSV exports are vulnerable to spreadsheet formula injection.**
`app/api/transactions/export/route.ts:240`, `lib/lifecycle/data-export.ts:361-366`.
Cells are quote-escaped for CSV syntax but a leading `=`,`+`,`-`,`@`,tab,CR is not neutralized;
`merchant_name` (Plaid-influenced) or user-set `notes` like `=HYPERLINK(...)` executes when the
export opens in Excel/Sheets. No neutralization exists anywhere. **Fix:** prefix cells starting
with those chars with `'` in both CSV helpers.

<a id="txn-4"></a>**TXN-4 — Medium — CSV/OFX import re-forks the rule matcher the spec forbids re-forking.**
`app/(app)/_actions/transactions.ts:667-682` (`importTransactions`). Its inline `matchRule`
reads raw `pattern`+`match_type` (`WHERE user_id=?` only), ignoring `pattern_normalized`,
`amount_cents` binding, entity keys, pass-through gating, and household-scoped rules. An
amount-bound rule `(VENMO,$1,200)→Rent` blankets **every** imported Venmo row into Rent. **Fix:**
use `loadRulesForScope` + `matchRule` from `lib/categories/match-rule.ts` (the canonical matcher
Plaid sync already uses).

<a id="txn-5"></a>**TXN-5 — Medium/Low — No server-side check that splits sum to the parent amount.**
`app/(app)/_actions/transactions.ts:557-609` (`splitTransaction`). Only per-amount format is
validated; nothing asserts `Σ|splits| == |parent.amount_cents|`. A client bug or crafted call
records splits that don't reconcile, and since aggregations count splits in place of the nulled
parent, budget/analytics totals silently invent or vanish money. **Fix:** reject when the cents
sum ≠ `abs(parent.amount_cents)` with a stable code (for the future REST mirror).

<a id="txn-6"></a>**TXN-6 — Low/Medium — `ensureSystemCategories` writes categories without cache invalidation.**
`lib/categories/system.ts:168-223`. First transfer-confirm creates "Account transfer" but doesn't
bust the v4 categories cache, so a warm cache can't resolve it and the just-confirmed transfer
renders "Uncategorized" for up to an hour. **Fix:** `invalidateCategoriesForUser` when
`writes.length > 0`.

Also: **TXN-7 (Low)** unbounded uncategorized scan in `lib/categories/apply-rules.ts:40-47`
(add `LIMIT`); **TXN-8 (Low)** manual create/import don't validate `account_id`/`category_id`
ownership (phantom rows, no cross-user leak since every aggregate filters `user_id`);
**TXN-9 (Info)** dead `user_id`-scoped helpers in `lib/mutations/transactions.ts` are a
household-regression trap — delete or re-scope.

**Verified clean (transactions):** no aggregate reads `flow_role` for cash-flow math; both
category-create paths force `kind='transfer'`; all ~40 exclusion-clause call sites correctly
split budget-judgment (`budgetSpend*`) vs charts/analytics (bare `transferExclusionClause`);
archived categories resolve via the archived-inclusive cache and pickers filter to active;
household scoping and bound params are consistent; the list uses cursor pagination + LIMIT with
covering indexes.

### 2.7 AI features

<a id="ai-1"></a>**AI-1 — High — Account deletion never purges a user's Vectorize transaction embeddings.**
`lib/lifecycle/deletion.ts:237-240` (called at 501).
`deleteUserVectorizeEmbeddings` is hard-coded `return { count: 0 }` with a comment claiming the
pipeline was removed — but `lib/ai/embeddings.ts` actively writes per-user transaction vectors on
every sync and mapping write. A deleted user's merchant names, categories, amounts, and dates stay
queryable in Vectorize **forever**, contradicting `specs/data-lifecycle-and-retention.md` which
documents a live `delete-ai-embeddings` step. **Fix:** look up the user's transaction ids before
the D1 wipe and call `deleteTransactionEmbeddings` (already exported, uses `VECTORIZE.deleteByIds`),
best-effort.

<a id="ai-2"></a>**AI-2 — Medium — Zero test coverage for `lib/ai/embeddings.ts`, the file the spec calls the only tenant boundary.**
`searchTransactions`'s `userId` `$eq`/`$in` filter is the sole isolation in Vectorize ("no
row-level security — the filter is the only thing separating users") yet has no regression test; a
future `||`-for-`&&` slip ships undetected. **Fix:** add tests asserting every `VECTORIZE.query`
carries a `userId` filter and opted-out ids are dropped pre-query.

**AI-3 (Low)** `generateHealthNarrative` has no self-contained opt-out check (its one caller gates
correctly) — move the `isAiOptedOut` check inside to match every other summary entry point.

**Verified clean (AI):** the opt-out contract is honored at every documented surface (summaries,
insights, ask, forecast/teen narratives, embeddings upsert+search, Plaid categorization, monthly
report, coach session-brief topics, bulk email, all four method mappers); Ask AI checks the Plus
tier server-side (402 `plus_required`) before any model call; model JSON output is allow-listed/
Zod-validated before any DB write (merchant-name injection can't escape into a written category);
budget caps + deterministic fallbacks mean AI paths degrade rather than 500.

### 2.8 Notifications / email / push

<a id="notif-1"></a>**NOTIF-1 — High — Pre-session-brief cron emails real coaches from the dev worker (prod-guard bypass).**
`src/workers/cron/meeting-cadence.ts:162` (and `:23-28` — `ENVIRONMENT` isn't even in
`CadenceCronEnv`). `sendBriefEmail` POSTs directly to `api.resend.com` with **no**
`suppressOutboundMessaging()` check. It runs hourly on both consumer workers and `RESEND_API_KEY`
is required on both, so the deployed **dev** worker emails real coaches a brief containing real
client names and financial data — exactly what the guard exists to prevent. **Fix:** guard at the
top of `sendBriefEmail` (return `true` so `last_brief_sent_at` stamps and dev doesn't retry), and
add `ENVIRONMENT` to `CadenceCronEnv`. Add a grep-based conventions test asserting every
user-facing Resend call site is guarded (exempting the admin-only `alert-email.ts`/`audit-integrity.ts`).

<a id="notif-2"></a>**NOTIF-2 — Medium — `sendSummaryEmail` Server Action bypasses the guard (currently dead code).**
`app/(app)/_actions/coach.ts:53-214` (raw fetch at 205). Emails a client their net-worth/budget/
goals summary via direct fetch — no guard, no send-counter, no text fallback. No caller today, but
it's an exported `"use server"` action; wiring a button makes the dev worker email a real client.
**Fix:** delete it or route through `trackedSend`.

<a id="notif-3"></a>**NOTIF-3 — Medium — Recurring invoice's second in-app/push notification is silently dropped while the first is unread.**
`lib/mutations/coach-payments.ts:427-433`. The `coach_invoice` `notify()` passes no `dedupeId`, so
it uses unread-duplicate mode: if last month's invoice notification is unread, this month's distinct
retainer invoice returns the old row's id with no new bell row and no push (email still sends).
**Fix:** `dedupeId: \`coach_invoice:${invoiceId}\``.

<a id="notif-4"></a>**NOTIF-4 — Medium — `notify()` deterministic-dedup race double-pushes.**
`lib/notifications.ts:87-124`. The WebSocket fanout and FCM dispatch aren't gated on the insert's
`meta.changes`, so two concurrent syncs with the same dedup key both dispatch push (one insert wins).
The crons avoid this correctly; `notify()` itself doesn't. **Fix:** skip both `waitUntil` dispatches
when `changes === 0` in dedupeId mode.

**NOTIF-5 (Low)** `lib/email.ts:82` logs the raw recipient `to` + `subject` on the suppressed path —
the redactor regex matches `email`/`recipient` but not `to`. Rename the key. **NOTIF-6 (Low)**
`coach_invoice` is absent from the preference-gate switch (always-on by fallback) and from the
notifications spec — add it explicitly + document.

**Verified clean (notifications):** `/api/webhooks/resend` fails closed, timing-safe HMAC, ±5-min
replay window, svix-id dedup; `/api/subscribe` is Turnstile + KV rate-limited and returns fake
success (no enumeration); unsubscribe flips both local prefs and the Resend topic; all five queues
have `max_retries:3` + DLQ; email dedup is defense-in-depth (`notification_log` + Resend
`Idempotency-Key`); FCM/Web-Push dead tokens are pruned on the documented error codes; the
NotificationHub DO re-attaches on hibernation and cleans up on close/error.

### 2.9 Lifecycle / deletion / admin / retention

<a id="life-1"></a>**LIFE-1 — Critical — Financial archives, exports, and reports live in the publicly-served R2 bucket under UUID-deterministic keys.**
`wrangler.jsonc:130-131,297` (binding `R2` = bucket `compound-files`, served at
`NEXT_PUBLIC_R2_PUBLIC_URL=https://assets.makeitcompound.com`); writes at
`lib/reports/monthly.ts:508-513,542` (`reports/<userId>/<YYYY-MM>.pdf|json`),
`lib/lifecycle/data-export.ts:458-459` (`exports/<userId>/<jobId>.json` — the full GDPR dump),
`src/workers/cron/daily.ts:1119` (`archives/transactions/<userId>/<month>.ndjson.gz` — plaintext
transactions). The same bucket serves avatars directly to the public custom domain, and the
report/export/archive keys are fully deterministic from a user UUID (UUIDs leak in API payloads,
to coaches, to partners). If the public domain serves the whole bucket, anyone with a user's UUID
downloads their transaction history unauthenticated. **Fix:** move non-avatar prefixes to a private
bucket, **or** restrict the `assets.makeitcompound.com` custom domain / add a Worker path rule so
only `avatars/*` + `coach-avatars/*` are publicly reachable. **Verify reachability first:**
`curl https://assets.makeitcompound.com/reports/<known-uuid>/2026-05.pdf` — this must 404. I
confirmed the shared bucket + deterministic keys by reading `wrangler.jsonc` and all three write
sites; live reachability depends on the custom-domain routing config (dashboard/network — verify
before sizing the fix, but the segregation fix is correct regardless).

<a id="life-2"></a>**LIFE-2 — High — Partial failure after `delete-d1` leaves an unrecoverable half-deleted account.**
`src/workers/workflows/account-deletion.ts:46-57,114-129`, `lib/lifecycle/deletion.ts:515-531`.
`delete-d1` runs before `delete-auth`; each step retries 3× then the instance errors permanently.
`findDueDeletions` selects **only** from `profiles`, which is already gone after `delete-d1`. If
`delete-auth` or `remove-marketing` exhausts retries during a Supabase/Resend outage, the hourly
drain never re-dispatches: the Supabase auth identity persists (the user can magic-link back into a
ghost account) and the marketing contact survives, with no alert. **Fix:** persist deletion state
outside `profiles` (a KV tombstone or a `deletion_jobs` row swept until `delete-auth` confirms)
and/or alert on errored workflow instances.

<a id="life-3"></a>**LIFE-3 — Medium — Deleting a sponsoring coach hard-cascades `sponsored_seats`, skipping the grace lifecycle and gate-cache bust.**
`src/db/migrations/0100_sponsored_seats.sql:30` (`ON DELETE CASCADE`), `lib/lifecycle/deletion.ts:306-353`.
Deleting a coach cascades the seat rows away instead of stamping `ended_at`, and never calls
`invalidateSponsoredClientGates`. Sponsored clients get **zero** 14-day grace, the
sponsorship-ended page can't render, and they hard-lock out when their 5-min gate cache expires —
violating the "rows stamp `ended_at`, never deleted" contract. **Fix:** lapse seats (stamp
`ended_at`) + bust client gates before the profile delete, so the cascade only removes already-lapsed
rows.

<a id="life-4"></a>**LIFE-4 — Medium — `/admin` middleware gate fails OPEN on the email half when `ADMIN_EMAIL` is unset.**
`middleware.ts:963-965` (`isAdminEmail = adminEmail ? … : true`), and `app/(admin)/layout.tsx`
checks role only. `ADMIN_EMAIL` is not schema-required, so an unset/typo'd value on prod leaves
`/admin/users` (all user emails), `/admin/audit`, `/admin/subscriptions` readable by any
`role='admin'` row. Inconsistent with the fail-closed API/action gates. **Fix:** `: false` in
middleware + add the email check to the layout fallback; consider schema-requiring `ADMIN_EMAIL` in prod.

<a id="life-5"></a>**LIFE-5 — Medium — Paddle customer PII is neither erased nor registered as retained.**
`lib/lifecycle/deletion.ts:199-235` cancels subs only; `lib/lifecycle/user-data-registry.ts` (the
self-declared source of truth) has no Paddle entry. Deleted users' email/name/address/invoices
persist at Paddle, undocumented. Likely legally retainable (MoR/tax) — but it must be a `retained`
registry entry with rationale, or a best-effort anonymize step. **Fix:** add the registry entry +
spec update.

**LIFE-6 (Low/Medium)** admin destructive actions (e.g. `revokeOrphan`, which revokes a user's live
Plaid items) have **no** step-up MFA — only `assertAdmin`; wrap them in `requireRecentMfa` per the
security spec. **LIFE-7 (Low)** the deleted user's own KV entries (`profile:`, `sub-gate:`,
`categories:`) are never busted (linger to ≤5-min TTL).

**Verified clean (lifecycle):** no code path DELETEs/UPDATEs interior `audit_log` rows (deletion
retains it); household-owner deletion frees partners before the cascade and busts their caches; the
grace schedule/cancel flow invalidates the profile cache and is step-up + type-to-confirm gated; the
hourly drain is idempotent via per-(user,day) workflow ids; all `/api/admin/*` + internal/jobs routes
are gated (bearer secret, constant-time, 404 on failure) and admin actions are audit-logged.

### 2.10 Background jobs / crons / reports / home-value

<a id="work-1"></a>**WORK-1 — High — Recurring-invoice generator duplicates on send failure / mid-run kill.** See **COACH-1** (same
root cause, found independently from the cron side).

<a id="work-2"></a>**WORK-2 — Medium — Monthly report: a crash between the R2 write and the email enqueue permanently suppresses that user's email.**
`src/workers/cron/monthly-report.ts:134-186`. The R2 object (134) is the idempotency key for the
whole build+send, but the enqueue is at 178. A consumer eviction in that window means the retry hits
`existing → return` (116-128) and the email never sends. Duplication is well-defended; loss is not.
**Fix:** in the `existing` branch, also check `notification_log` for `monthly_report` that month and
enqueue if absent.

<a id="work-3"></a>**WORK-3 — Medium — Yahoo/FMP, Browser-Rendering PDF, and CF-API fetches have no timeout and bypass `lib/resilience.ts`.**
`lib/funds/fmp.ts:83-85,148-150,197-200` (serial over ≤120 symbols inside the 02:00 batch),
`lib/pdf/render.ts:66-73`, `src/workers/cron/daily.ts:652-660`. A hung (not erroring) upstream stalls
the whole cron invocation toward the Workers wall-clock kill, taking concurrently-running sibling
tasks down with it. **Fix:** wrap each in the existing `withTimeout` (~10s market data, ~30s PDF).

<a id="work-4"></a>**WORK-4 — Medium — Home-value refresh: failing + manual-override rows starve the monthly batch.**
`lib/home-value/refresh.ts:56-104`. `home_value_last_synced_at` advances only on a successful
non-override write, so `not_found`/failing/override rows sort first forever; once they reach
`HOME_VALUE_REFRESH_BATCH` (500) in a single once-a-month `LIMIT` batch, healthy accounts never
refresh again. **Fix:** stamp a `last_attempted_at` (or bump `last_synced_at`) on failure/override too.

**WORK-5 (Low)** `checkD1Sizes` runs untimed CF-API fetches *before* the daily `allSettled` batch —
same timeout treatment. **WORK-6 (Low)** the working-tree `lib/sanity.ts:24-42` retry wrapper
`{...sanityClient}` drops prototype methods (only `fetch` survives) and retries on non-transient 4xx —
export `{ fetch: retriedFetch }` explicitly and retry only on network/5xx. **WORK-7 (Low)** the
email-queue `renderEmail` switch has no `default`, so an unknown type (main-deploys-before-consumer
skew) throws into the DLQ instead of the `email_no_body` skip.

**Verified clean (workers):** all 8 `/api/jobs/*` routes use timing-safe `verifyJobsTrigger` (fails
closed on unset secret); the queue consumer does per-message try/catch with individual ack/retry and
all five queues declare DLQs in both envs; the monthly-report PDF contract fails closed to JSON+email
with per-user fanout isolation; home-value gates (404 + cron no-op + Plus-tier + provider-throw) are
all enforced; cost-alert math and once-per-(metric,threshold,month) dedup are sound.

### 2.11 Web ↔ mobile parity

<a id="parity-1"></a>**PARITY-1 — High — Transfer-pair review has no REST mirror, no mobile surface, and no deferral note.**
`app/(app)/app/transactions/transfer-actions.ts` (+ `SuggestedTransfersCard.tsx`, `lib/transfers/pairing.ts`).
No `app/api/` file imports the pairing helper, `transactionSchema` carries no suggestion field, and
`web-parity-gaps.md` has no "transfer" entry. Plaid sync inserts `transfer_pairs` as `status='suggested'`
"for user review"; web renders confirm/reject but a mobile-only user never sees them, so inter-account
transfers stay counted as spending in every aggregate and the two clients render divergent states for the
same row. A **landed** silent gap (≥3 commits old). **Fix:** add REST mirrors calling the same
`lib/transfers/pairing` helpers, expose suggestion state as an optional `transactionSchema` field, build
the mobile affordance — or, minimally, add a rationale row to `web-parity-gaps.md` + the spec mirror map.

<a id="parity-2"></a>**PARITY-2 — Medium — Forecast planned events: mobile reads but can't write, no deferral note.**
`app/(app)/app/forecast/actions.ts` (`createPlannedEvent`/`deletePlannedEvent`) has no `/api/*planned*`
mirror, yet `GET /api/forecast` ships `plannedExpenses`/`plannedIncome` and `mobile/app/(app)/forecast.tsx`
renders them. A mobile user's forecast includes planned events they can't add/edit/delete. **Fix:** add
`POST`/`DELETE /api/forecast/planned-events` mirrors + a mobile sheet, or a rationale row.

**PARITY-3 (Medium)** `specs/mobile-and-api.md` mirror map lags: assignments/homework rows (mirrors exist
and are consumed) and transfer-actions are absent. **PARITY-4 (Low)** `web-parity-gaps.md:94`
"Retirement holdings" row is a deferred-verification TODO, not a rationale — restate or verify.
**PARITY-5 (Low)** `formatMoney` is copy-pasted 4× on web while `packages/shared/utils/currency.ts` exists —
consolidate (extend `formatCurrency` with a currency-code param).

**Verified clean (parity):** every stable error code mobile depends on (`same_category`, `owner_only`,
`income_synced`, `account_cap_reached`, `plus_required`, the cover quartet) exists server-side with exact
spelling; coach payments v1 follows the mirror contract end-to-end (shared `lib/mutations/` helper,
`satisfies`-pinned shapes, gate at all three seams, gaps-file updated same-change); no `FlatList`,
`DateTimePicker` only inside `DateField`, budget editor operates on the raw target, no module-level color
snapshots.

### 2.12 API conventions & spec/doc drift

<a id="api-1"></a>**API-1 — High — Coach invite-resend re-queries the invitation without `coach_id` scoping (IDOR).**
`app/api/coach/invites/[invitationId]/resend/route.ts:53-56`. After `resendInvitation()` validates
ownership, a second SELECT fetches the invitation again **without** `coach_id`, so a coach can resend
another coach's invitations and expose their client email addresses. **Fix:** add `AND coach_id = ?`
bound to `user.id` on the second query. *(Also from this sweep: `coach/billing/portal` returns bare 404
on unauth and skips the coach-approval check other billing routes enforce — Medium; and invite POST uses
`.flatten()` where other routes use `.error.issues` — Low.)*

<a id="spec-1"></a>**SPEC-1 — Medium (release-blocking) — Five feature files are untracked; specs lag the working-tree behavior.**
`git status` shows `??` for `specs/coach-payments.md`, `lib/coach/payments-access.ts`,
`components/app/OutstandingInvoiceBanner.tsx`, and two test files — yet `CLAUDE.md:32`,
`specs/README.md:92`, and `lib/api/errors.ts:124` (tracked, modified) already **reference** them. If the
commit omits the untracked files, the references dangle and the gate module is missing → **build break**.
Plus: `specs/mobile-and-api.md:112-113` omits the new `payments_not_on_plan` 402 gate;
`specs/notifications-and-realtime.md` omits both new notification types (`coach_invoice`,
`subscription_superseded`); `docs/coach-payments-v1-design.md` points to a spec described as "when built"
that now exists. **Fix:** `git add` the five files in the same commit and patch the three spec omissions
before this change is "done" under the repo's specs-ship-with-code rule.

**Verified clean (API conventions):** `lib/api/errors.ts` vs `lib/api-error.ts` are **complementary,
not duplicates** — the former is the contract/schema/stable-codes layer that re-exports the latter's
runtime helpers; converging imports is optional cleanup, nothing is broken. Zod body validation is
effectively universal (the two exceptions are a documented beacon and an auth'd single-boolean read); no
raw `err.message` reaches consumer response bodies; every "unauthenticated" route is intentionally public
with a confirmed safeguard (beacons, signature-verified webhooks, unguessable-token capability URLs,
HMAC unsubscribe, prefix-allow-listed R2 proxy); the four mutation-via-GET routes are all defensible
(magic-link targets, cache write-through, RFC 8058 dual GET/POST unsubscribe).

---

## 3. Cross-cutting themes & systemic fixes

These are the patterns behind the individual findings — fixing the pattern prevents the next instance.

1. **Public-vs-private storage segregation (LIFE-1).** Sensitive artifacts must never share a bucket with
   public-served assets. Split `compound-files` into public (`avatars/*`) and private (everything else),
   or gate the public domain to the avatar prefixes. Add a test/CI check that report/export/archive keys
   are only ever written to the private binding.

2. **Prod-guard is opt-in, not enforced (NOTIF-1/2).** Every outbound sender must funnel through
   `trackedSend`/`sendQueuedEmail`; the two direct-`fetch` senders prove the guard is bypassable. Add a
   **grep-based conventions test** that fails CI if any `api.resend.com` fetch or push dispatch exists
   outside the guarded helpers (exempting the two admin-only alert senders).

3. **Cache-invalidation and idempotency belong at the write helper, not the route (TXN-1/2/6, NOTIF-3/4,
   COACH-1/WORK-1/2, BILL-2).** The recurring pattern is "a new write path forgot to bust / dedup." Push
   `invalidateRecurringCaches` + `invalidateCategoriesForUser` down into the shared `lib/mutations/` and
   `lib/transfers/` helpers so callers can't forget; make dedup key on the durable side-effect (a
   `notification_log` / `issued_at` marker), and gate every push/email dispatch on the insert's
   `meta.changes`.

4. **Deletion completeness across systems (AI-1, LIFE-2/3/5).** The deletion orchestrator handles D1 well
   but leaks Vectorize, Paddle PII, sponsored-seat lifecycle, and its own workflow recovery. Drive
   deletion off a durable tombstone (not the `profiles` row it deletes), and make
   `user-data-registry.ts` genuinely exhaustive (every external system = a handled or `retained`-with-rationale entry, enforced by the registry test).

5. **The test suite can't see SQL (TEST-1).** Because D1 is mocked with canned rows everywhere, no test
   can catch a wrong column, a missing `user_id` scope, or drift against the 118 migrations. This makes
   most authz/query findings above **structurally invisible** to CI. Highest-leverage infra investment:
   a better-sqlite3 (or miniflare) harness that applies all migrations and runs the riskiest queries
   (gateForApp, envelope math, deletion cascade, cross-tenant authz) against real schema.

6. **Specs and commits must ship atomically (SPEC-1, and the doc-drift notes throughout).** The
   untracked-files risk is a process gap; the spec omissions are the recurring "same-change" rule not
   being met. A pre-commit check that fails when a tracked file references an untracked path would catch
   the build-break class.

---

## 4. Test coverage (summary)

**Verdict: good unit breadth, systemic integration blind spot.**

- **No real-SQL harness / migrations never executed (TEST-1, systemic).** Every Jest D1 call is a
  canned-row mock keyed on SQL substrings; the only migration-aware test *reads them as text*. Real schema
  is exercised only by `e2e/seed-d1.ts` against 3 tables.
- **`src/workers` is 21-of-28 untested** and **excluded from coverage measurement**, so the gap is
  invisible to the threshold gate — including the account-deletion workflow and the 1,784-line
  `queue-consumer.ts`.
- **~17% of the 249 API routes have tests**; the security sweep `api-route-auth.test.ts` is a *static text
  grep*, not a behavioral authz test. `cross-user-isolation.test.ts` has only 7 tests for a multi-tenant
  finance app.
- **`lib/plaid/sync.ts` ~15% statements**, **`lib/sessions.ts` zero**, **no encryption key-rotation test**
  (a rotation bug would brick every Plaid token silently).
- **Test-quality spot-checks** confirmed the mock-everything pattern: the deletion, data-export, Paddle
  webhook route, and audit-anchor tests assert SQL *substrings* and canned returns — e.g. the GDPR export
  test's "no `access_token_encrypted`" assertion is tautological (the mock never returns that column), and
  it could not detect a dropped `WHERE user_id=?` cross-user leak. The pure-function tests
  (`verifyAuditChainRows`, session-timeout, step-up HMAC) are genuinely adversarial and strong.
- **e2e** is 22 mostly-smoke specs (page-loads, role boundaries, gate redirects); no interactive flow
  completion (budget setup, categorize/split, coach invite→accept, MFA enrollment).

Highest-value additions: (1) the SQL harness above; (2) cross-tenant authz tests for the coach-payments
`[invoiceId]` routes and coach invite-resend (would have caught API-1); (3) an account-deletion workflow
test asserting `audit_log` retention + step ordering + Vectorize purge; (4) an encryption
`V1→V2` rotation round-trip; (5) a prod-guard conventions grep test (NOTIF-1).

---

## 5. Consolidated spec / doc drift

Ship these in the **same** change as the code, per the repo rule:

- **`specs/coach-payments.md`** — untracked; `git add` it (SPEC-1). Add it to the CLAUDE.md topic table and
  `specs/README.md` index (both already reference it).
- **`specs/mobile-and-api.md`** — add the `payments_not_on_plan` 402 gate to the coach-payments mirror rows
  (112-113); add assignments/homework and transfer-actions rows to the mirror map (PARITY-3).
- **`specs/notifications-and-realtime.md`** — add `coach_invoice` and `subscription_superseded` types +
  the invoice email path; correct "Implemented by `lib/email/`" to root `lib/email.ts`; note the admin-alert
  prod-guard exemption after NOTIF-1 is fixed.
- **`specs/data-lifecycle-and-retention.md`** — the Vectorize step is documented but is a code no-op (AI-1);
  add the Paddle-customer retention entry (LIFE-5); add the daily cron's actual retention sweeps (dismissed
  notifications >30d, the `LOG_RETENTION` windows) which the schedule omits.
- **`specs/budget-methods.md` + CLAUDE.md** — narrow the "only `resolveClientBudgetMethod` reads
  `budget_setup.budget_method`" invariant to routing/gating (display reads are by-design) (BUD-4).
- **`specs/background-jobs-and-workers.md`** — add the missing crons to the inventory
  (`renewal-reminder`, `weekly-digest`, `daily-safe-to-spend`, `budget-method-events`, `vectorize-backfill`);
  remove the stale `"0 3 * * 1"` comment in `queue-consumer.ts:318`.
- **`lib/api/errors.ts:124`** / **`docs/coach-payments-v1-design.md`** — drop the "when built" language now
  that the spec exists.

---

## 6. Appendix — suggested fix sequence

**Before the next prod deploy (blockers):**
1. LIFE-1 — verify R2 public reachability (`curl`), then segregate buckets / restrict the domain.
2. NOTIF-1 (+NOTIF-2) — add the prod-guard to `sendBriefEmail`; delete/guard `sendSummaryEmail`.
3. SPEC-1 — `git add` the five untracked files; patch the three spec omissions.
4. API-1 — add `coach_id` scoping to invite-resend.

**Before launch (high, correctness/data):**
5. BILL-1 + BILL-2 — guard `cancelImmediately`; make dedup reprocess `failed` events.
6. TXN-1 (+TXN-2/6) — bust caches in the transfer/bulk-delete/system-category write paths.
7. COACH-1/WORK-1 — fix the recurring-invoice anchor + add the run lock.
8. AI-1 — wire `deleteTransactionEmbeddings` into deletion.
9. LIFE-2/3 — durable deletion tombstone + sponsored-seat grace on coach deletion.
10. PARITY-1 — REST mirror + mobile surface (or a documented deferral) for transfer pairing.

**Hardening (medium/low), batch as capacity allows:** TXN-3 (CSV injection), TXN-4 (import rule fork),
TXN-5 (split-sum), AUTH-1/2, LIFE-4/5/6, WORK-2/3/4, NOTIF-3/4, BUD-1/2, PLAID-1, and the doc-drift sweep.

**Infrastructure (systemic, schedule deliberately):** the real-SQL test harness (TEST-1) and the two
CI conventions tests (prod-guard grep, tracked-references-untracked-path check) — these prevent whole
classes of the above from recurring.

---

*Generated 2026-07-01 by a 12-agent parallel audit (billing, coach payments, Plaid, auth/security,
budget-methods, transactions, AI, notifications, lifecycle/admin, workers/crons, web↔mobile parity, test
coverage + API/spec sweep). Every finding carries a file:line and a verification note in the agent
transcripts; the two headline items (LIFE-1, BILL-1) were re-verified by hand for this document.*
