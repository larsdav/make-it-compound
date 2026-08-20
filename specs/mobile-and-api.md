# Mobile & API Surface

## Purpose

The native iOS/Android apps (Expo / React Native, `mobile/`) consume the
same REST `/api/*` routes the web app uses, authenticated by bearer JWT. The web
app uses Server Actions (which mobile cannot call), so every mobile-relevant
action has a parallel REST mirror backed by the same shared SQL helper.

## Invariants

- **Web and mobile MUST stay in sync — parity is a hard rule.** Any change to web
  behavior MUST be made mobile-friendly and mirrored to `mobile/` so the two
  clients never diverge. Concretely, in the SAME change:
  - A new/changed consumer Server Action gets its REST mirror created/updated (both
    call the same `lib/mutations/` helper).
  - A changed response shape updates `schemas/api/responses.ts` (both sides).
  - A new screen/field/flow on web gets a corresponding mobile implementation, OR an
    explicit deferral noted in `mobile/docs/web-parity-gaps.md` — never a silent gap.
  - A web change is not "done" until its mobile impact is handled (mirrored or
    explicitly deferred). Same change, not later. This mirrors the docs/spec rule.
- **Mobile authenticates via `Authorization: Bearer <supabase-jwt>`**, verified
  through the JWKS path in `lib/auth/api-user.ts` (ES256 — NOT HS256). Web uses
  cookies. Both resolve to the same verified `user_id`.
- **`getApiUser` also enforces the MFA mandate server-side (2026-07-08).** An
  enrolled caller presenting an `aal1` token on a data route is denied (returns
  null → the route's normal 401), closing the bearer-surface gap where a
  stolen-password `aal1` token could read data despite enrolled TOTP. Compliant
  mobile sessions are always `aal2` (the `(app)/_layout` gate challenges before
  any data screen), so they never hit this; a rare `aal1` mobile session is
  already sitting on the challenge screen, so no mobile client change was
  needed. Staged via `MFA_API_ENFORCEMENT` (`off`|`log`|`enforce`); full
  mechanism in [auth-and-sessions.md](auth-and-sessions.md).
- **Every consumer Server Action has a REST mirror, both calling the same
  `lib/mutations/` helper** — no duplicated SQL. The Server Action and the API
  route both `openWriteSession` + `flushBookmark`; cache invalidation +
  `revalidatePath` stay in the caller. See
  [database-and-migrations.md](database-and-migrations.md).
- **Cross-user safety on every mirror.** `WHERE user_id = ?` (or household-scoped
  `sharedResourceWhere`) is mandatory. No-row-matched returns **404** (not 403) and
  fires `detectUnauthorizedAccess`.
- **Shared response schemas are the single source of truth.**
  `schemas/api/responses.ts` defines response shapes; the server uses `satisfies`,
  the mobile app re-exports via `import type` (no Zod in the RN bundle). See memory
  `mobile-shared-response-schemas`.
- **Stable error codes are part of the contract.** e.g. budget cover returns
  `same_category | missing_from | missing_to | insufficient`; goal roundup returns
  `{ completed, newTotal }`. Mobile depends on these — never rename.
- **`mobile/` is its own package** — excluded from the web tsconfig + jest
  scopes. Run its tests from inside the directory (`cd mobile && npx vitest run`).

## Mobile-only routes

| Route | Purpose |
|---|---|
| `GET  /api/mobile/boot` | Cold-start payload: user, profile, subscription, gate decision, unread count, server time |
| `GET  /api/mobile/dashboard` | One-round-trip home-screen aggregate (shape `mobileDashboardResponseSchema`): live-month totals (transfer-excluded, profile-timezone month boundaries — same math as the web dashboard hero), top-5 categories with spend+budget, 5 recent transactions, accounts with server-computed `health` (`healthy`/`stale` >24h/`reauth`), `hasCoach`; 2026-06-11 also OPTIONAL `safeToSpendCents`/`safePerDayCents` (web hero formula: income − spend − upcoming unseen bills − `computeEarmarked` goal earmarks) — optional so clients tolerate an undeployed server and hide the card; 2026-07-13 also OPTIONAL `safeToSpendBreakdown` (discriminated `kind: default\|pyf` line items behind the figure — income/spent/upcoming bills/earmarks, or PYF income/savings target/room/spent) mirroring the web hero's tap-to-see-the-math popover — hide the affordance when absent |
| `GET  /api/mobile/version` | Soft/hard upgrade gate from KV `mobile:version:{ios,android}`; returns `{ minimum, latest, storeUrl, blocked, updateAvailable, message?, maintenance? }`. Public (pre-auth) |
| `POST /api/mobile/diagnostic` | Native-client crash/diagnostic escape hatch (2026-07-27): authed + rate-limited (10/min), body `{ kind, message, stack?, step?, build?, platform? }`, writes ONLY to the structured observability log (fingerprint `mobile-diagnostic:<kind>`). Level by kind (2026-07-28): kinds matching `/(_fatal\|_hang\|_error)$/` → `captureException` error-level with the CLIENT-provided stack only; all other kinds (healthy-path breadcrumbs like `signout_begin`/`signout_step`) → `captureMessage` info-level, so a normal sign-out never emits error events. Exists because iOS Sentry delivery + OTA channel were both dead on locally-archived builds 58–66; the mobile sign-out crash trap (`mobile/lib/signout-trap.ts`) reports through it. Deliberately NO web mirror |
| `GET  /api/coach/mine` | The caller's connected coach or `{ coach: null }` (shape `coachMineResponseSchema`; same first-name + last-initial privacy reduction as the directory) |
| `POST /api/analytics/event` | Client-emitted `track()` events (`{ event, metadata?, value? }`). Event name validated against an explicit CLIENT_EVENTS allowlist — billing/coach-approval funnel events stay server-emitted only; userId always from the bearer token; metadata stamped `surface: "mobile"`. Rate-limited 60/min/user |
| `POST /api/devices/register` | Upsert FCM/APNs token `{ platform, token, appVersion? }`; first REAPS the token from any OTHER user (ownership is exclusive per install — a shared/handed-down device can't leak the prior user's push; see [notifications-and-realtime.md](notifications-and-realtime.md)) |
| `POST /api/devices/unregister` | Idempotent delete by `{ token }` |

## Server Action ↔ REST mirror map

| Server Action (`app/(app)/_actions/*`, re-exported via the `app/(app)/actions.ts` barrel) | REST mirror |
|---|---|
| (mobile-ONLY, no web equivalent) Store IAP entitlement grant | `POST /api/billing/apple/verify` `{transactionId}` (iOS) and `POST /api/billing/google/verify` `{purchaseToken}` (Android) — the purchase/restore round-trip (`mobile/lib/iap.ts` → PlanPicker on both platforms). Server fetches authoritative state from the store's server API (App Store Server API / Play Developer API — which also ACKNOWLEDGES the Play purchase) and writes via that store's single writer; stable codes `apple_not_configured` \| `google_not_configured` \| `transaction_not_found` (client retries; shared slug — PlanPicker overrides copy) \| `purchase_pending` (Google slow payment methods) \| `unknown_product` \| `wrong_account` \| `family_shared` \| `provider_conflict` \| `apple_unavailable` \| `google_unavailable`. Boot additions (additive-optional): `subscription.billingProvider` (`paddle\|apple\|google`), `householdCovered`. Web billing routes 409 `store_billed` on live store-billed rows. (specs/subscriptions-and-billing.md §Store billing) |
| `createAccount` | `POST /api/accounts` |
| `submitTestimonial` (`app/(app)/app/share-your-story/actions.ts`) | `POST /api/testimonials` — both call `lib/mutations/testimonials.dbSubmitTestimonial`; stable code `testimonial_locked` (409) when an approved story is edited client-side. No mobile screen yet (web-parity-gaps: email-link-driven one-shot) |
| (read) referral code + stats (`/app/settings/refer`) | `GET /api/referrals` — `{ code, url, pendingCount, rewardedCount, rewardedThisYear, cap }` via `lib/referrals.getReferralStats`. Mobile "Refer a Friend" screen (native share sheet) is a planned follow-up riding this mirror — see session-handoff |
| (read) coach referral code + stats (`/coach/settings?tab=refer`, coach-refers-coach loop) | `GET /api/coach/referrals` — same field set (shape `coachReferralsResponseSchema`; `url` is `/r/coach/<code>`) via `lib/coach/referrals.getCoachReferralStats`; role gate coach\|admin (403 otherwise). Mobile: "Refer a Coach" row + native-share bottom sheet on the coach settings screen (2026-07-09) |
| (read) Compound Wrapped stats (`/app/wrapped`) | `GET /api/wrapped?year=` — the `AnnualWrapped` stats object (shape `annualWrappedResponseSchema`; default year = `currentWrappedYear`, previous year through January like the web page). Mobile screen: `mobile/app/(app)/wrapped.tsx` (2026-07-09) |
| `createWrappedShareAction` / `revokeWrappedShareAction` (`app/(app)/app/wrapped/actions.ts`) | `GET`/`POST`/`DELETE /api/wrapped/share` — the opt-in, revocable PUBLIC Wrapped share link; all call the shared `lib/mutations/wrapped-share.ts` helpers (frozen whitelisted snapshot — counts/percentages/directions/method label ONLY, never dollar amounts or account/merchant/category names; 64-hex-char crypto token; revoke → public `/wrapped/share/[token]` 404s). Shapes `wrappedShareStateResponseSchema` / `wrappedShareRevokeResponseSchema`; stable code `wrapped_not_ready` (409, < 3 active months). POST is idempotent while a share is active. Mobile shares the URL via the native share sheet |
| `renameAccount` / `updateAccount` | `PATCH /api/accounts/[id]` (name-only vs full body) |
| `deleteAccount` | `DELETE /api/accounts/[id]` |
| (read) accounts list | `GET /api/accounts` — 2026-06-11: rows carry `lastSyncedAt` (`plaid_items.last_synced_at`) so the mobile “Synced X ago” stamp matches the web accounts page (`balanceUpdatedAt` moves on the balance-cache cadence and must not drive that label) |
| `updateTransactionCategory` / `updateTransactionNote` | `PATCH /api/transactions/[id]` — `createRule: true` (with a non-null `categoryId`) additionally learns a household category_rule from the merchant and back-applies it, the mirror of web's "make this a rule" / `confirmAiCategoryAsRule`; shared write path `lib/mutations/category-rule-learn.ts` (2026-06-12). Mobile affordance: "Always use this category" on the transaction detail screen |
| `createTransaction` | `POST /api/transactions` (income = negative cents). Both sides validate `accountId`/`categoryId` against the caller's household scope (2026-07-01 TXN-8) — stable codes `account_not_found` \| `category_not_found`. (`splits_sum_mismatch` is reserved for a future split-editor mirror — the web `splitTransaction` action already enforces it.) |
| `deleteTransaction` | `DELETE /api/transactions/[id]` (`is_manual=1` in WHERE) |
| `bulkUpdateTransactionCategory` | `POST /api/transactions/bulk` `{op:"categorize",ids,categoryId}` |
| `bulkDeleteTransactions` | `POST /api/transactions/bulk` `{op:"delete",ids}` |
| `bulkSetExcludedFromRate` | `POST /api/transactions/bulk` `{op:"exclude",ids,excluded}` — shared `dbBulkSetExcludedFromRate` helper (spend rows only); busts the txn-derived caches (2026-06-22) |
| `createCategory` | `POST /api/categories` (accepts `color`; `flowRole` sets the wealth-building tag; server forces `kind='transfer'` when set — lib/categories/flow-role) |
| `updateCategory` / `archiveCategory` | `PATCH /api/categories/[categoryId]` (`archived` field folds both; `color`, `kind`, and `flowRole` editable — a non-null `flowRole` wins over any requested `kind` (same transfer enforcement); setting `kind` keeps `is_income` in lockstep; archive/unarchive is audited from BOTH the web action and this mirror). `GET /api/categories` returns `color` (added 2026-06-10 — mobile renders per-category colors) and takes `?includeArchived=1`. Mobile's `api.categories.list` fetches WITH `includeArchived=1` (2026-06-12): archived categories must resolve name/icon for historical transactions; mobile pickers filter `!c.archivedAt` before offering (the resolve-vs-offer rule — specs/transactions-and-categorization.md) |
| `createCategoryRule` | `POST /api/category-rules` — shared validation + upsert SQL in `lib/mutations/category-rules.ts` (`prepareRuleInput` rejects unusable patterns and payment-network wildcards with stable codes `unusable_pattern` / `wire_needs_amount`) |
| `deleteCategoryRule` | `DELETE /api/category-rules/[ruleId]` — household-aware scope + seeded-default tombstone (migration 0075) shared via `dbDeleteCategoryRule` |
| `applyCategorizationRules` | `POST /api/category-rules/apply` — BOTH call `lib/categories/apply-rules.applyCategorizationRulesForUser` (same `matchRule` engine as Plaid sync; busts txn-derived caches; returns `{applied}`) |
| rules page list (`/app/settings/rules`) | `GET /api/category-rules` — household rules + caller's pre-household solo rules, each annotated with the `lib/categories/rule-conflicts` analysis (`smart`, `fires`, `issues[]`) so mobile renders the same warnings. Shape `categoryRulesResponseSchema`. Mobile screen: `mobile/app/(app)/settings/rules.tsx` |
| `getBudgets` | `GET /api/budget?month=YYYY-MM-01` — household-scoped read (uses `sharedResourceWhere`; returns shared budget rows for all household members). Each row carries the budgets row `id` + `rollover` flag (for the rollover toggle), `rolloverCents` + server-computed `spentCents` AND `previousMonthSpentCents` (transfer-excluded, refunds netted, floored at 0, income categories 0 — the SAME envelope math as the web budget page and `lib/budget/threshold-alerts.ts`, so mobile rows can never disagree with web rows or push alerts; prev-month drives the mobile MoM trend chip). Envelope math lives in `lib/budget/envelopes.ts`, shared with the coach client-budget mirror |
| `upsertBudgets` | `PUT /api/budget` — BOTH call the household-aware `dbUpsertBudgets` (`lib/mutations/budgets.ts`), which stamps `household_id` and merges onto the existing shared row (matching a legacy `household_id IS NULL` orphan by any member's `user_id`). Solo users take the simple `ON CONFLICT(user_id, category_id, month)` path. (2026-07-02: the REST mirror previously inlined the solo path unconditionally, so a partner's mobile save created a shadow `household_id IS NULL` row that never merged into the household budget — corrected to the shared writer, which also collapsed the action's per-row SELECT N+1 into one pre-fetch + batch.) |
| `copyLastMonthBudget` | `POST /api/budget/copy-last-month` |
| `coverFromCategory` | `POST /api/budget/cover` (stable error codes) |
| `deleteBudget` | `DELETE /api/budget/[id]` |
| `toggleBudgetRollover` (_actions/budget.ts) | `PATCH /api/budget/[id]` `{rollover: boolean}` — same household-scoped UPDATE; the mobile category sheet's "Roll over unspent budget" switch (added 2026-06-10) |
| `setCategoryTarget` / `removeCategoryTarget` (sinking-fund targets, migration 0059) | `GET`/`PUT`/`DELETE /api/budget/targets` — shared write helpers `lib/mutations/category-targets.ts`; GET computes progress server-side (savedCents = current-month rollover carry, `lib/category-targets.ts` math). Mobile surfaces it in the budget category sheet's "Savings target" section (2026-06-12) |
| budget bucket drill-down (no Server Action — client-fetched on both, like the method `*/summary` reads) | `GET /api/budget/bucket-transactions?bucket_id=<id>` — the transactions inside one budget bucket/envelope/category for the live budget month (2026-06-22). Owner-scoped (Gap 2); `spentCents` reconciles EXACTLY to the bucket's on-screen spend bar because the read mirrors each method's `compute*SpendForUsers` helper (envelope = "explicit mapping wins", all signs/no exclusion; zero-based/custom/50-30-20 = `amount_cents>0` + `budgetSpendExclusionClause`). Only the four mapping methods respond; plan_ahead (inferred buckets) + PYF (no buckets) → 409 `no_drilldown`. Shape `bucketTransactionsResponseSchema`. Surfaced as a slide-over (web `components/budget/BucketTransactionsSheet.tsx`) / bottom sheet (mobile `mobile/components/BucketTransactionsSheet.tsx`) opened by tapping a bucket on the method dashboard. Helpers: `listEnvelopeMonthTransactions` (envelope/setup.ts) + `lib/budget-methods/bucket-drilldown.ts` (the other three) |
| web /app/interest page (server-rendered) | `GET /api/interest` — BOTH call `lib/interest/summary.getInterestSummary` (extracted from the page 2026-06-12) so the aggregation can never drift. Shape `interestSummaryResponseSchema`. The page's edit affordances ride existing mirrors (`PUT /api/tax-inputs`, `POST /api/debts` / `PATCH /api/debts/[id]`); payoff math is `amortize` (web `lib/interest/payoff.ts`, mobile `@compound/shared` `utils/payoff.ts` — jest-guarded sync like brand.ts). Mobile screen: `mobile/app/(app)/interest.tsx` |
| `createDebt` / `updateDebt` / `deleteDebt` (`_actions/debts.ts`) | `POST /api/debts` / `PATCH` / `DELETE /api/debts/[id]` (+ `GET` reads; shapes `debtSchema`/`debtDetailSchema`). POST shares `dbCreateDebt` (`lib/mutations/debts.ts`). Both writers accept the freedom-classification override `treatment` (`"auto"\|"payoff"\|"strategic"`; normalized by the shared `normalizeDebtTreatment` — `"auto"`/null → stored NULL; 2026-07-08, previously web-only so mobile could never set/clear it), and (re)linking `accountId` re-snapshots `starting_balance_cents` from that account's current balance / clears it on unlink (the PATCH previously left the snapshot anchored to the PREVIOUS account). `GET /api/debts` list rows return `treatment` so the mobile editor prefill + list chips ("Crush it"/"Good debt") match web. Mobile: `mobile/components/DebtFormSheet.tsx` + `mobile/app/(app)/debts/` |
| `applyRoundupToGoal` | `POST /api/goals/[goalId]/roundup` (clamps to target) |
| goal contribution / debt payment entry edit+delete (web `LedgerHistory`) | `PATCH`/`DELETE /api/goals/[goalId]/contribute/[contributionId]` and `/api/debts/[id]/pay/[paymentId]` — recompute the clamped goal total / debt balance from the full ledger after the mutation; refuse account-linked goals/debts (400). Mobile: tap a ledger row on an unlinked goal/debt detail screen (2026-06-22) |
| `upsertNetWorthSnapshot` | `POST /api/net-worth/snapshot` (month AND value computed server-side via `loadHouseholdNetWorth` — the client body is ignored, so a stale client can't persist a divergently-classified household snapshot) |
| `getPaySchedule` / `savePaySchedule` / `deletePaySchedule` | `GET` / `PUT` / `DELETE /api/pay-schedule` (shape `payScheduleResponseSchema`) |
| profile edit (settings) | `GET` / `PATCH /api/profile` — PATCH accepts `fullName`, household/income fields, the "Complete your paycheck" pre-tax fields (`pretax401kCents`, `pretaxMatchCents`, `pretaxHsaCents`, `grossIncomeCents` — feed the real savings rate / FI date; mobile profile screen renders them since 2026-06-22), `notificationPrefs`, and `preferredTimezone` (Intl-validated IANA zone; drives month boundaries; busts the middleware profile cache). GET returns these + `preferredTimezone`. Also backs the mobile onboarding profile step (`mobile/app/onboarding/profile.tsx`) for name/household/income. |
| `saveOnboardingAnswers` (web wizard profile step survey) | `POST /api/onboarding/answers` — BOTH call shared `dbSaveOnboardingAnswers` (`lib/mutations/onboarding.ts`): UPSERTs `onboarding_answers` (biggest stress + emergency-fund status) and mirrors `monthlyTakeHome` onto `profiles.monthly_income_cents`. Body `OnboardingAnswersBody` (`@compound/shared` `onboarding.ts`; option labels mirror the web wizard verbatim). Mobile screen: `mobile/app/onboarding/profile.tsx` (name/household/income via PATCH /api/profile; survey here). |
| `sendClientMessage` / `markClientThreadRead` (client→coach chat) | `GET` / `POST` / `PATCH /api/coach/messages` — coach id resolved server-side from the active connection; shapes `coachMessagesResponseSchema` / `coachMessageSendResponseSchema`. Mobile screen: messaging bottom sheet in `mobile/app/(app)/coach.tsx`. |
| `sendCoachMessage` / `markCoachThreadRead` (coach→client chat) | `GET` / `POST` / `PATCH /api/coach/clients/[clientId]/messages` — `assertCoachAccess` gate; admin bypass can read but not send. Mobile screen: `mobile/app/(coach)/clients/[id]/index.tsx` (message sheet). |
| web coach dashboard roster (`app/(coach)/coach/page.tsx`) | `GET /api/coach/clients` — roster + health enrichment via `lib/coach/roster.ts` (same plaid/budget-health math as the web page; keep in lockstep). Coach/admin role gate; includes coach-private `lastSessionAt` + `sessionsThisWeek`. Shape `coachClientsResponseSchema`. |
| web client view header (`/coach/clients/[id]`) | `GET /api/coach/clients/[clientId]` — roster row + latest-note preview. REAL connection required (admin bypass → 404; bypass viewers must not receive note fields). Shape `coachClientDetailResponseSchema`. |
| `ClientView` budget (read-only) | `GET /api/coach/clients/[clientId]/budget?month=` — same shape + `lib/budget/envelopes.ts` math as the client's own `GET /api/budget`, scoped through the CLIENT's household. No write counterpart (coaches never mutate client data). Access logged. |
| `ClientView` transactions (read-only) | `GET /api/coach/clients/[clientId]/transactions` — same params/shape as `GET /api/transactions` with the subject swapped to the client. No PATCH. Access logged. |
| `ClientView` category-name enrichment | `GET /api/coach/clients/[clientId]/categories` — the CLIENT's active categories (client-household-scoped), shape `categoriesResponseSchema`. Required because category ids are PER-USER: a coach's own `/api/categories` can never resolve a client's names/icons. Mobile coach budget/transaction screens MUST use this, never `api.categories.list`. |
| session-note actions (`coach/clients/[id]/notes/actions.ts`) | `GET`/`POST /api/coach/clients/[clientId]/notes` + `PATCH`/`DELETE /api/coach/clients/[clientId]/notes/[noteId]` — same `lib/coach/session-notes` helpers (encryption, 20k limit, audit, access log). Admin bypass refused for read AND write. Shapes `sessionNote*Schema`. Mobile derives the session-type badge from the note's leading markdown heading (no `type` column). |
| `sendCoachInvite` (`coach/invite/actions.ts`) | `POST /api/coach/invites` `{email, personalMessage?}` — same `createCoachInvitation` primitive + invitation email + audit. Stable error codes: `client_limit_reached` \| `no_active_coach_subscription` \| `invite_email_failed`. |
| (invite page pending list) | `GET /api/coach/invites` → `{invitations:[{id,email,status,expiresAt,createdAt}]}` (approved coach; token hash never serialized) (2026-06-22) |
| `resendCoachInvite` (`coach/invite/actions.ts`) | `POST /api/coach/invites/[invitationId]/resend` — same `resendInvitation` primitive (refreshes token + expiry) + invitation email + audit. Stable error code: `invite_email_failed` (2026-06-22) |
| `reacceptLegal` (`app/legal/reaccept/actions.ts`) | `POST /api/legal/reaccept` `{accepted: true}` (literal — checkbox enforced server-side) — both call `lib/legal/reaccept-write.ts`. Mobile learns about staleness from boot's `staleLegalDocs` and BLOCKS both zones until accepted (the web middleware's reaccept redirect doesn't cover the bearer path). |
| `requestExport` (data-export-actions.ts) | `POST /api/account/export` `{format: json\|csv}` — step-up gated (bearer header accepted, see auth-and-sessions.md); both call `lib/lifecycle/data-export.requestDataExport`. Download stays at `GET /api/account/export/[id]/download`. |
| `getActiveSessionsForCurrentUser` / `revokeSessionAction` / `revokeAllOtherSessionsAction` (sessions-actions.ts) | `GET /api/sessions` · `DELETE /api/sessions/[id]` · `POST /api/sessions/revoke-others` — same `lib/sessions` helpers; revokes are step-up gated; `isCurrent` derives from the bearer token's `session_id` claim (`getApiCallerSid`). Stable codes: `step_up_required` \| `current_session`. |
| `regenerateRecoveryCodesAction` / `getRecoveryCodeStatusAction` | `GET` / `POST /api/auth/recovery-codes` — POST requires aal2 + step-up; same `lib/mfa/recovery-codes` helpers. |
| `removeAuthenticatorAction` (`settings/mfa-actions.ts`) | `POST /api/auth/mfa/unenroll` — removes the caller's verified TOTP factor(s); aal2 + step-up gated. Performs the unenroll SERVER-SIDE via the service-role admin API (a client-side `supabase.auth.mfa.unenroll` can't be gated). Codes: `step_up_required` \| `mfa_not_enrolled`. Mobile MUST call this (`api.auth.unenrollMfa`), never the Supabase client directly (2026-07-02 step-up-bypass fix — see auth-and-sessions.md). |
| (no web action — new bearer infra) | `POST /api/auth/step-up` — mints the `x-mic-step-up` proof from a fresh `totp` amr claim. Codes: `mfa_not_enrolled` \| `mfa_required` \| `unavailable`. (Behavior: [auth-and-sessions.md](auth-and-sessions.md).) |
| web /app/bills page (server-rendered) | `GET /api/bills` — `lib/recurring` bills + income; shape `billsResponseSchema` (carries `frequencyDays` so weekly/biweekly label identically to web; 2026-06-11 also `lastDate`/`anchorMonth`/`expectedCents` so mobile projects this month's occurrences with the shared `utils/bills.ts` math — same total as the web calendar; 2026-07-13 also optional `logoUrl` on bills + income rows — the Plaid Enrich merchant logo aggregated by `lib/recurring`, rendered via `MerchantAvatar` with the category emoji fallback so recurring rows look like transaction rows). |
| `markBillNotRecurring` / `undoMarkNotRecurring` / `setBillFrequency` (`app/bills/actions.ts`) + `snoozeStaleSubscription` (_actions/recurring.ts) | `POST /api/recurring/overrides` `{merchantKey, op: exclude\|clear\|set_frequency\|snooze_stale, frequencyMonths?\|frequencyDays?}` — same `lib/recurring-overrides` helpers (key normalized server-side) + `invalidateRecurringCaches`. `snooze_stale` (2026-06-12) requires `frequencyMonths` and dismisses the "Possibly cancelled" badge for one detection cycle (`setStaleSnoozed`). Stable code: `invalid_frequency`. Mobile surfaces it all as the RecurringOverrideSheet on bills + subscriptions rows (snooze button shows on stale merchants). |
| web /app/forecast page (server-rendered) | `GET /api/forecast` — BOTH call `lib/forecast-build.buildForecastPayload` (extracted from the page 2026-06-10) so the projections can never drift. Week bill/income rows carry an optional `logoUrl` (2026-07-13, Plaid Enrich merchant logo — clients render `MerchantAvatar` with the emoji fallback; older payloads/servers simply omit it). |
| coach action-items actions | `GET`/`POST /api/coach/clients/[clientId]/action-items` + `PATCH`/`DELETE …/[itemId]` — same `lib/coach/action-items`; admin bypass refused. |
| coach goal-proposals actions | `GET`/`POST /api/coach/clients/[clientId]/goal-proposals` + `DELETE …/[proposalId]` (withdraw) — same `lib/coach/goal-proposals`. |
| coach cadence action | `GET`/`PUT /api/coach/clients/[clientId]/cadence` — same `lib/coach/cadence`. PUT body `{cadence, nextSessionAt?}`; `nextSessionAt` drives the 24h pre-session auto-brief cron. Mobile cadence card sets the next-session date (2026-06-22) — was cadence-only. |
| coach payment services (`coach/payments/payments.actions.ts`: `saveCoachServiceAction` / `archiveCoachServiceAction`) | `GET`/`POST /api/coach/payments/services` + `DELETE /api/coach/payments/services/[serviceId]` — reusable offerings (one_off/package/recurring). Shared `lib/mutations/coach-payments`. Coach/admin gate + the coach-payments feature gate (`coachPaymentsFeatureEnabled` + Pro-plan `coachCanUsePayments`, lib/coach/payments-access.ts) — **402 `payments_not_on_plan`** on create when either fails. Stable codes `COACH_PAYMENT_ERROR_CODES` (`invalid_recurring` \| `service_archived`). Shapes `coachService*Schema`. **v1 track-only** (docs/coach-payments-v1-design.md). Mobile deferred (see web-parity-gaps.md). |
| coach invoices (`issueCoachInvoiceAction` / `sendCoachInvoiceAction` / `markInvoicePaidAction` / `voidCoachInvoiceAction`) | `GET`/`POST /api/coach/payments/invoices` + `POST …/invoices/[invoiceId]/send` \| `/paid` \| `/void` — issue (optionally `send:true` = draft→sent+email), send/resend, COACH-mark-paid (no processor — v1 track-only), void. `assertCoachAccess` gate on issue; the mutation re-checks the connection. Create/send are ALSO feature-gated — **402 `payments_not_on_plan`**; read/mark-paid/void stay ungated so a downgraded coach can close out existing invoices. Codes `not_connected_client` \| `invoice_not_draft` \| `already_paid` \| `invoice_not_found`. `status='overdue'` derived at read time from `dueAt`. Shapes `coachInvoice*Schema`. Mobile deferred. |
| `confirmTransferPair` / `rejectTransferPair` / `unlinkTransferPair` / `markTransactionAsTransfer` (`app/transactions/transfer-actions.ts`) | `GET /api/transactions/transfer-pairs` (suggested pairs, ≤25 newest) + `POST …/transfer-pairs/[pairId]` `{action: confirm\|reject\|unlink}` + `POST …/transfer-pairs` `{txnId}` (manual mark) — same `lib/transfers/pairing.ts` helpers (which own the `invalidateRecurringCaches` bust); confirm stamps both legs with the Account-transfer system category. USER-scoped (a pair's legs are single-user by construction — deliberately unlike the household-scoped txn list). Codes `pair_not_found` \| `transaction_not_found`. Shapes `transferPairsResponseSchema`/`transferPairMutationResponseSchema`. Mobile: `SuggestedTransfersCard` above the transactions list (2026-07-01, closes audit PARITY-1). |
| `createPlannedEvent` / `deletePlannedEvent` (`app/forecast/actions.ts`) | `POST /api/forecast/planned-events` + `DELETE …/planned-events/[id]` — both thin wrappers over shared `lib/mutations/planned-events.ts` (same Zod schema incl. the impossible-date refine, 100-event cap, user-OR-household delete scope). Events ride the `GET /api/forecast` payload. Codes: 409 `event_cap_reached` \| 404 `not_found`. Shapes `plannedEventCreate/DeleteResponseSchema`. Mobile: Plan-an-Event sheet on the forecast screen (2026-07-01, closes audit PARITY-2). |
| coach homework (`assignments.actions.ts`) | `GET`/`POST /api/coach/clients/[clientId]/assignments` + `PATCH`/`DELETE …/assignments/[assignmentId]` — same `lib/coach/assignments`; `assertCoachAccess`, admin bypass refused; DELETE is a soft-dismiss, never a hard delete. Shape `assignmentsResponseSchema`. |
| client homework (dashboard `HomeworkCard` actions) | `GET /api/assignments` (dismissed hidden) + `PATCH /api/assignments/[id]` `{status: open\|done}` / `{clientNote}` — strictly client-scoped (foreign ids no-op). |
| `clientSetActionItemStatus` | `GET /api/action-items` + `PATCH /api/action-items/[id]` `{status}` — client-scoped (`setStatusByClient`; foreign ids no-op). |
| `acceptGoalProposal` / `declineGoalProposal` | `GET /api/goal-proposals` + `POST /api/goal-proposals/[id]` `{decision: accept\|decline}` — accept claims the proposal (race-safe) then inserts the goals row, identical to the web action. 409 `already_decided`. |
| client invoice reads (their coach-issued bills; no Server Action — folds into `/app/settings/billing` via `ClientInvoicesCard`) | `GET /api/invoices` + `GET /api/invoices/[invoiceId]` — CLIENT-scoped (a foreign id → 404, no id-space leak). Read-only: the client never writes invoice state (single-writer = the coach action). The web card renders server-loaded invoices with a "Pay →" link out to the coach's own `payLinkUrl` (Compound never processes the money). Shapes `coachInvoices*`/`coachInvoiceSchema`. Mobile (2026-07-01): dashboard `OutstandingInvoiceBanner` + read-only `ClientInvoicesCard` on settings → Subscription; Pay opens the coach's external link in the browser (store-safe). |
| coach discussion points (no Server Action — REST-only from both platforms; web toggles via `DiscussionFlagButton` on ClientView rows and reads/clears via `DiscussionPointsCard`) | `GET`/`PUT`/`DELETE /api/coach/clients/[clientId]/discussion-points` — 🔖 session-prep flags on a client's categories/transactions (migration 0115, compound-sessions; synced replacement for the old device-local Sets, 2026-07-01). PUT `{itemType, itemId, label, detail?}` idempotent upsert; DELETE `{itemType, itemId}` or `{all: true}`; every mutation returns the refreshed list. Same `lib/coach/discussion-points`; `assertCoachAccess`, admin bypass refused (coach-private, like notes — the client has NO surface for these). Shape `discussionPointsResponseSchema`. |
| avatar upload (settings) | `POST` / `DELETE /api/profile/avatar` — migrated 2026-06-10 from cookie-only `createClient` to `getApiUser` so mobile multipart uploads authenticate over bearer. |

**Billing cancellation flow** is API-first (no Server Action — the web UI
calls the same routes mobile would): `POST /api/billing/cancel` (`{reason,
details?}`), `POST /api/billing/pause` (`{months:1|2|3}`), `POST
/api/billing/resume`, `POST /api/coach/billing/cancel` (`{reason, details?,
acknowledgeClients?}`, 409 `acknowledge_required` carries `activeClients`).
A native cancel/pause screen is **deferred** — mobile users manage billing on
the web settings page for now.

**Plan switch (upgrade/downgrade)** is also API-first: `POST
/api/billing/change-plan` (`{plan: "monthly"|"annual"}`) and `POST
/api/coach/billing/change-plan` (`{plan: "starter"|"growth"|"pro"}`) switch the
plan IN PLACE via `provider.changePlan` (Paddle's portal can't self-serve plan
switches — it only cancels). Stable codes: `no_active_subscription` \|
`same_plan` \| `price_missing`. Mobile mirror: `api.billing.changePlan` on
`/app/settings/subscription` (web: `AnnualUpsellBanner` + the billing page's
`ChangePlanButton`). Full behavior: specs/subscriptions-and-billing.md §Plan
switch.

**Read-only card mirrors** (server-rendered web cards exposed as GET for the
mobile dashboard, no Server Action behind them):

| Web surface | REST mirror |
|---|---|
| `WealthBuildingCard` (dashboard, `getWealthBuildingTotals`) | `GET /api/wealth-building?months=` (shape `wealthBuildingSchema`; saving + investing `flow_role` rollup, household-scoped; window is CALENDAR months — current month-to-date + `months−1` whole months, UTC boundaries (2026-07-13; was a rolling 30-day lookback, which mislabeled prior-month transfers as "This Month"); client auto-hides when `combinedCents ?? totalCents <= 0`). **`totalCents` is TRANSFERS-ONLY and stays that way** — declared pre-tax (401k/match/HSA, invisible to the transfer rollup) rides the optional `pretaxOwnCents`/`pretaxMatchCents`/`combinedCents` fields added 2026-08-20, prorated onto the same window (`proratePretaxForWindow`); absent when the household declared none. No mobile screen renders this yet (`api.wealthBuilding()` is wired, unconsumed) |
| `/app/progress` (Progress surface: score trend, streaks, badges, wins — 2026-07-09) | `GET /api/progress` — both clients call the one shared `lib/progress.getProgressForUser` (KV 6h; badge evaluation on miss). Shape `progressResponseSchema`. Mobile screen: `mobile/app/(app)/progress.tsx`; dashboard dial: `mobile/components/HealthScoreCard.tsx`. Contract: [engagement-and-progress.md](engagement-and-progress.md). |
| `GettingStartedChecklist` (dashboard) | `GET /api/getting-started` (items/dismissed/essentialsDone — definitions MUST stay in lockstep with `DashboardBelowFold.tsx`) · `POST /api/getting-started` (dismiss, mirrors the `dismissGettingStarted` Server Action). Shape `gettingStartedResponseSchema`. Mobile card: `mobile/components/GettingStartedChecklist.tsx`. |
| `RoundupCard` (dashboard weekly round-up) | `GET /api/roundup` — same 7-day window + eligible-goals shaping as the web dashboard; "apply" reuses the existing goal-contribution endpoint (no new writer). Shape `roundupResponseSchema`. Mobile card: `mobile/components/RoundupCard.tsx`. |
| (mobile-first; no web card) spending-insights rail | `GET /api/insights/spending` — deterministic current-month vs 3-month-average anomalies per category/merchant, max 5, household-scoped, 6h KV cache (TTL-only — txn writes don't bust it). Shape `spendingInsightsResponseSchema`. Distinct from the weekly AI card at `/api/insights/latest`. |
| net-worth trend (mobile dashboard stat) | `GET /api/net-worth/snapshot` — latest two monthly snapshots (`current` null until this month is recorded); mobile POSTs a snapshot once per launch. `?history=N` (1–24, clamped) additionally returns the last N snapshots oldest→newest in an optional `history` key (drives `mobile/app/(app)/net-worth.tsx`); omitted = the lean two-row read is unchanged. Shape `netWorthSnapshotsResponseSchema`. |
| net-worth milestone banner | `GET /api/milestones/net-worth` (+ `DELETE ?key=` to dismiss) — mobile surfaces it on the net-worth screen. Shape `netWorthMilestoneResponseSchema`. |
| notifications bell (`NotificationsBell` actions) | `GET /api/notifications` (list) · `PATCH /api/notifications` `{id}`/`{}` (web bell mark-read) · per-row `PATCH /api/notifications/[id]` (mark read — mobile) and `DELETE /api/notifications/[id]` (dismiss); all reach `lib/notifications.markRead`/`dismiss`, user-scoped. Mobile uses the item-route PATCH (the web bell uses the collection-route PATCH); both must stay live or the mobile mark-read 405s (the 2026-06-21 incident). |
| coach session brief (web client page card) | `GET /api/coach/clients/[clientId]/session-brief` (`?refresh=1` regenerates; 4h KV cache; 10/min rate limit per pair). Shape `sessionBriefResponseSchema`. Mobile card: `mobile/components/SessionBriefCard.tsx` on the client dashboard. |
| `/app/reports` + `ReportsList` (monthly reports list/detail) | `GET /api/reports/monthly?limit=` (list, shape `monthlyReportsListResponseSchema`, each item carries `hasPdf`) · `GET /api/reports/monthly/[month]` (full report) · `GET /api/reports/monthly/[month]/pdf` (streams the cron-rendered PDF from R2; 404 if none). Mobile screen: `mobile/app/(app)/reports/index.tsx`. |
| restore-offer interstitial (`/app/onboarding/[method]/restore-offer`, server-rendered) | `GET /api/budget-method/restorable` — the active (incomplete) setup's method + its restorable archived predecessor (`{ archivedSetupId, archivedAt, summaryLine, templateWarning } \| null`); recap built by the shared `lib/budget-methods/restore-summary.ts`. Shape `budgetMethodRestorableResponseSchema`. Mobile screen: `mobile/app/onboarding/restore-offer.tsx`. |
| `/app/analytics` method-lens card (2026-06-12) | `GET /api/analytics/method-lens` — current-month spend in the method's own terms via the shared `lib/budget-methods/analytics-lens.ts` (`lens: null` for zero-based/custom by design). Shape `methodLensResponseSchema`. Mobile card: `mobile/components/method-dashboard/MethodLensCard.tsx` on the analytics screen. |
| booking-scheduler ingest (bring-your-own; no Server Action — the web embed `fetch`es it directly) | `POST /api/coach/booking-ingest` — a client's completed Calendly/Cal.com embed booking (forwarded from the widget's origin-guarded `postMessage`). Resolves `(coachId, clientId)` from the caller's active `coach_connections` row server-side and NEVER trusts identity from the body (`{ provider, startTime? }` advisory only). Sets the coach's next-session pointer (`setNextSessionOnly`, preserving cadence) + notifies the coach. Shared helper `lib/mutations/coach-booking-ingest.ts`. Mobile: route is ready; the in-app WebView embed that forwards the event is a tracked follow-up (see web-parity-gaps.md). |

**Method-aware page framing (2026-06-12 — full table in
[budget-methods.md](budget-methods.md) §Method-aware page surfaces)** rides
existing mirrors via OPTIONAL fields: `transactionSchema.methodBucket` +
`methodBucketId` (GET /api/transactions list AND the single-txn GET; the id
is the assignment TARGET preselecting the manual bucket picker — web chip
`MethodBucketChip`, mobile detail card `MethodBucketCard`; see
budget-methods.md §Inline bucket assignment), `askResponseSchema.method/methodName` (POST
/api/ask), `monthlyReportResponseSchema.method/methodName/methodSummary`,
`billsResponseSchema.planAheadCoverage`, the forecast payload's
`methodCommitments`, and `budgetMethodSettingsResponseSchema`'s
`monthlyIncomeCents`/`planAhead`/`payYourselfFirst` (drive the mobile
budget-screen bucket band + goals-screen PYF card via `useBudgetMethod`).

**Budget-method surface is REST-first** (Sprints 1–5 shipped no Server
Actions): the picker/setup/summary/mapping/change/restore routes are
documented in [budget-methods.md](budget-methods.md) and consumed verbatim
by the mobile flows under `mobile/app/onboarding/` + the dashboard sections
in `mobile/components/method-dashboard/` (Gap 3, 2026-06-11).

**Household transaction sharing + attribution (2026-06-28).** `GET
/api/transactions` AND `GET /api/transactions/[id]` are now **household-scoped**
(`getHouseholdReadScope` + `householdScopeSql` → `user_id IN (...)`), matching the
web pages and the shared budget — previously the mirror returned the caller's
rows only, so the mobile list couldn't reconcile with the household budget
aggregates. Each sibling member's row carries the OPTIONAL `transactionSchema.owner`
field (`{id,name,avatarUrl}`, non-null only for a NON-caller row; `avatarUrl` is
an absolute R2 URL or null → initials) → the "Shared from X" avatar chip on the
web row and the mobile row (`OwnerChip` in `mobile/components/ui/TransactionRow.tsx`).
**Metadata is editable household-wide:** `PATCH /api/transactions/[id]`
(category / note / one-off) and `POST /api/transactions/bulk` (categorize /
exclude) scope their UPDATE to `user_id IN (<household>)`, so either member may
edit the other's rows (splits too, on web). **Delete stays owner-only** —
`DELETE /api/transactions/[id]` + the bulk `delete` op keep `user_id = <caller>`
(mobile hides the detail-screen delete button when `owner` is set; web shows it
only on the caller's own manual rows). Solo users collapse to `user_id = self`
with no `owner`. Edits are audited under the actor (caller).

**Transaction detail payload (2026-07-15).** `GET /api/transactions/[id]`
returns the widened `transactionDetailResponseSchema` — the base row plus
`merchantNameNormalized`, `categorySource`/`aiConfidence`, `account`,
`category`, `splits`, `transferPair` (+counterpart), `isRecurring`,
`recurringStream` (Plus-gated server-side), and `merchantHistory` — assembled
by the shared `lib/transactions/detail.ts` helper that ALSO renders the web
`/app/transactions/[id]` page, so the surfaces can't drift. Every new field is
additive + `.optional()`/nullable by contract (older app builds keep parsing);
each is a best-effort enrichment the server may omit on lookup failure. The
PATCH response is unchanged (base `transactionSchema`). Full behavior:
[transactions-and-categorization.md](transactions-and-categorization.md)
§Transaction detail.

**Receipt attachments (2026-07-15).** Upload/stream/delete are REST-only —
`POST /api/transactions/[id]/attachments` (multipart), `GET/DELETE
/api/attachments/[id]` — with **no Server-Action twin by design** (multipart
uploads don't fit actions; web calls the same routes). Mobile thumbnails
fetch the auth-gated GET with the bearer header. Stable codes:
`attachment_limit` (409), `attachment_too_large` (413). Detail payload's
`attachments` field is additive-optional; mobile hides the whole section
when the field is absent (older server can't accept uploads). Spec:
[transactions-and-categorization.md](transactions-and-categorization.md)
§Receipt attachments.

**Receipt inbox (0139).** REST-only like attachments:
`GET/POST /api/receipts/inbox`, `GET/DELETE /api/receipts/inbox/[id]`,
`POST /api/receipts/inbox/[id]/match`. Wire shape
`receiptInboxResponseSchema` (candidates are server-suggested; the match is
always an explicit user action). Stable codes: `inbox_full` (409) +
the shared upload codes. The Plus tax bundle
(`GET /api/tax-summary/receipts?year=` → zip; `no_tax_receipts`,
`tax_receipts_too_large`) is web-first — mobile defers the download surface
(binary zip; note in web-parity-gaps if demanded).

**Receipt intelligence wire (0138).** Each attachment may carry an optional
`extraction` object (status enum + merchant/date/total + items + derived
`totalMatch`/`suggestedCategory`/`suggestedSplit`) — all additive-optional.
`POST /api/attachments/[id]/extract` re-runs the scan async-202 (images +
PDFs, 10/hr/user, `extract_unsupported`; 402 `plus_required` for base tier —
AI extraction is Plus-gated 2026-07-15, capture stays free). Mobile applies the CATEGORY suggestion
via the existing PATCH and renders the SPLIT suggestion read-only (split
editing is a documented web-only non-goal). Suggestions are never
auto-applied on either client. **Item-tag corrections (2026-07-16):**
`PATCH /api/attachments/[id]/item-category` `{index, categoryId|null}`
rewrites one line item's stored category tag and returns the refreshed
attachment (suggestions recomputed). `items[].index` is additive-optional —
older builds keep the read-only chip. Not Plus-gated. Stable codes:
`no_extraction` (409), `bad_category`, `bad_item_index` (400). Both clients
call this route directly (no Server-Action twin, same as the other
attachment mutations). **Item search (2026-07-16):** `GET /api/transactions?q=`
also matches receipt line-item names; matched rows carry
`receiptItemMatch` (additive-optional) — mobile renders it as the
"Receipt: …" row hint. The web list's receipt-peek dialog is a documented
web-only non-goal (web-parity-gaps.md).

**HSA vault + FIRE plan (2026-07-21).** REST-only like receipts (no
Server-Action twin): `GET /api/hsa/vault`, `POST /api/hsa/reimbursables`,
`PATCH|DELETE /api/hsa/reimbursables/[id]`, `GET /api/hsa/packet` (PDF —
binary, web-first like the tax zip), `GET|PUT /api/planning/settings`. All
402 `plus_required` on base tier (whole surface is Plus, no free leg). Wire
shapes `hsaVaultResponseSchema` / `planningSettingsResponseSchema`
(camelCase, in `schemas/api/responses.ts`). Stable codes: `already_tagged`
(409), `bad_transaction`, `bad_amount`, `bad_attachment` (400). Accounts
create/PATCH accept optional `taxTreatment` ('' clears, omitted leaves
untouched); GET `/api/accounts` echoes it (additive-optional). **HSA vault
native screens SHIPPED (2026-07-21)** — vault screen, transaction-detail
tag action, account picker (mobile analytics are server-emitted by these
routes; clients add none). The PDF packet is web-only by design (binary,
tax-zip precedent). **The FIRE plan screen is the one deferral** —
rationale + pickup notes in `mobile/docs/session-handoff.md` (2026-07-21)
and [financial-planning.md](financial-planning.md) §Mobile parity; the
client event `plan_whatif_used` is allowlisted on `/api/analytics/event`
for when it lands.

**Manual core-field edits over PATCH (2026-07-15).** `PATCH
/api/transactions/[id]` additionally accepts optional `name` / `date` /
`amount` (positive dollars string, like create) / `isIncome` — manual rows
only, OWNER-only, via the same `dbUpdateManualTransactionFields` helper as
the web Server Action. Stable codes: 409 `has_splits` when an amount edit
hits a split row; non-manual/foreign rows 404. Manual fields apply before
any metadata fields in the same request and a failure fails the whole PATCH.
Spec: [transactions-and-categorization.md](transactions-and-categorization.md)
§Manual transaction edits.

## API conventions (all `/api/*`)

- Bearer or cookie auth → verified `user_id`. Zod-validated input. `{ error, code?,
  issues? }` error shape via `apiError()` for new routes (legacy migration
  incremental). No `SELECT *`, always `LIMIT`. See [security.md](security.md).
- Full route inventory lives under `app/api/`; [docs/api.md](../docs/api.md) is the
  human-readable index.

## Native push pipeline

See [notifications-and-realtime.md](notifications-and-realtime.md). Tokens →
`device_tokens` (migration 0018); dispatch via FCM HTTP v1
(`FCM_SERVICE_ACCOUNT_JSON`); dead-token pruning + type-based coalescing.

## Universal Links / App Links

- `app/well-known/apple-app-site-association/route.ts` — iOS. A ROUTE HANDLER
  behind a `next.config.ts` rewrite since 2026-07-23 (was
  `public/.well-known/`): OpenNext serves `public/` assets from the asset
  layer where `headers()` rules never apply, so the extensionless static file
  shipped with NO Content-Type and Apple silently drops the association on
  wrong MIME. The route sets `application/json` itself. `[PLACEHOLDER:TEAMID]`
  must be replaced with the 10-char Team ID before release.
- `public/.well-known/assetlinks.json` — Android SHA-256 of the Play upload
  key. Stays static: the `.json` extension already yields `application/json`.
- Serving model + verify commands: `public/.well-known/README.md`; guarded by
  `__tests__/app/agent-discovery.test.ts`.

## Native client (`mobile/`)

Expo SDK 54 + RN 0.81.5 + `expo-router` + Supabase JS + `expo-notifications` +
`expo-secure-store` (refresh-token storage). EAS Build/Update/Submit preconfigured
in `mobile/eas.json`. Uses the bundled design system (Inter font, theme
tokens, Card/Button/ListRow/StatStrip/ScreenHeader primitives — `TextInput`s need
explicit `fontFamily`). See memory `mobile-design-system`.

### Adaptive layout & orientation (Android large screens, 2026-07-06)

Android 16 ignores orientation/resizability restrictions on ≥600dp screens for
apps targeting SDK 36 (the Expo SDK 54 default), so the client MUST render
correctly on tablets/foldables. Invariants:

- **Phones stay portrait; ≥600dp screens rotate.** The Android manifest lock is
  rewritten to `unspecified` (`mobile/plugins/withAndroidAdaptiveOrientation.js`);
  phones re-lock at runtime via `mobile/lib/orientation.ts` (policy keys off the
  PHYSICAL screen so tablet split-screen never wrongly locks). app.json's
  top-level `"orientation": "portrait"` MUST stay — it drives the iOS lock
  (`ios.supportsTablet` stays `false`; iPad support is a deliberate non-goal
  until the store listing is ready for it).
- **Single-column content, capped and centered on wide screens.** All width
  caps come from `mobile/constants/layout.ts` (content 672 = web `max-w-2xl`,
  sheets 640); `Screen`, `BottomSheet`, `ActionSheet`, and `TabBar` apply them
  centrally. Screens MUST NOT hardcode their own breakpoint numbers, and MUST
  NOT snapshot `Dimensions` at module scope (use `useBreakpoint()`).
- Tablet-optimized multi-column/two-pane layouts are a deliberate non-goal for
  now (see `mobile/docs/web-parity-gaps.md`).
- Plaid's `LinkActivity` portrait lock is inside the Plaid SDK — out of our
  control; Android 16 ignores it on large screens.

## Pre-launch checklist (mobile)

- [ ] Apply migration 0018 (`device_tokens`) to all D1 envs
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Fill iOS Team ID (`app/well-known/apple-app-site-association/route.ts`) + Android SHA-256 (`public/.well-known/assetlinks.json`)
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV
- [ ] Verify Universal Links via Apple's CDN validator
- [ ] Test push to a real device
- [ ] App Store Reader-exemption form filed (or StoreKit fallback ready)

## Implemented by

- `lib/auth/api-user.ts` — bearer/JWKS verification
- `lib/mutations/*` — shared SQL (one file per domain)
- `schemas/api/responses.ts` — shared response shapes
- `app/api/mobile/*`, `app/api/devices/*`, `app/api/**` — REST surface
- `mobile/**` — RN client; `mobile/docs/web-parity-gaps.md` — deliberate web-only deferrals with rationale

## Tests

- Web: `__tests__/` route + mutation suites (jest)
- Mobile: `mobile/__tests__` (vitest, run from inside the dir: `cd mobile && npx vitest run`)
