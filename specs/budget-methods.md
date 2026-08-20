# Budget Methods (Sprint 1: Plan Ahead · Sprint 2: coach methodology + zero-based · Sprint 3: 50/30/20 + method-aware AI · Sprint 4: custom coach-defined method · Sprint 5: customer-initiated method change · Sprint 6: Pay Yourself First · Sprint 7: Envelope)

Budget methods make the budgeting *methodology* a first-class concept: one
`budget_setup` row per user records which method they budget with, with
method-specific fields in a JSON column and queryable shared concepts
(fixed bills, sinking funds, zero-based categories, 50/30/20 example
categories) in their own tables.
Sprint 1 shipped the three-bucket plan (fixed bills / day-to-day spending /
sinking funds) and its flow at `/app/onboarding/three-buckets`. Sprint 2 adds
coach-level methodology settings (default + per-client override), the
zero-based method (`/app/onboarding/zero-based` + dashboard view + AI
transaction mapping), the consumer method picker, and method-carrying coach
invites. Sprint 3 adds the 50/30/20 method
(`/app/onboarding/fifty-thirty-twenty` + ring dashboard + AI bucket mapping +
coach mini-ring card) and the method-aware AI summary system
(`lib/ai/summaries/` — session prep, spending summary, anomaly narration,
re-engagement, all routed by the client's resolved method; detail in
[specs/ai-features.md](ai-features.md)). Sprint 4 adds the custom method —
a coach-DEFINED framework: the coach builds a bucket template at
`/coach/settings/methodology/custom`, clients onboard at
`/app/onboarding/custom` against a SNAPSHOT of it, with dynamic AI bucket
mapping, a per-client template override, and custom AI summary generators.
Sprint 5 makes the method change customer-initiated: a "Budget method"
settings card (`/app/settings/budget-method`) with a self-serve change flow,
archive-don't-delete semantics on `budget_setup` (`archived_at` +
`archived_reason`, append-only `budget_method_history`), a restore-offer
interstitial when switching back to a previously completed method, a coach
notification email + "review recommended" roster banner, and the removal of
every budget-method rollout flag — all methods are live. Sprint 6 adds Pay
Yourself First (`pay_yourself_first`) — the simplest method in the system and
the deliberate on-ramp: one savings target (fixed $ or percentage of income),
one available-to-spend number, NO transaction categories, a best-effort
savings-transfer detector, a flag-for-coach-review action on transactions,
and a 60-day upgrade prompt whose `pyf.method_upgraded` event validates the
graduate-to-a-structured-method thesis. Sprint 7 adds Envelope (`envelope`) —
"zero-based plus carry": monthly funding per named envelope, strict
carry-forward of unspent AND overspent balances (`envelope_ledger` snapshots,
lazy month roll, no cron), AI transaction→envelope mapping, and its own
dashboard/onboarding/AI generators (§Envelope below).

The existing-user migration (2026-06-11, migration 0089) closes the gap for
users who predate Sprint 1: consumers with no `budget_setup` row are caught by
a universal dashboard guard, shown a one-time "Welcome back" interstitial
(`/app/welcome-back`) with a streamlined pick-and-go path (their accounts are
already connected), and monitored by a daily cron check until the backlog
drains.

## Invariants

- **No consumer ever sees a method-less dashboard (existing-user migration).**
  `/app` redirects any consumer with NO active `budget_setup` row before
  rendering: never-prompted users go to `/app/welcome-back` once
  (`profiles.setup_prompted_at` stamps on first render), later visits go to
  `/app/onboarding/method` (the universal entry). The guard decision is the
  pure `setupGuardRedirect` (`lib/budget-methods/migration.ts`). Coach/admin
  roles are exempt, and an active row in progress is NOT redirected — it keeps
  the Sprint-5 "Setup in progress" dashboard card. Account-onboarding and
  subscription gating stay the middleware's job — the guard never duplicates
  them.
- **The welcome-back interstitial is shown (forced) at most once per user** —
  `setup_prompted_at IS NULL` is the only trigger; the stamp is never cleared
  or moved. Selections post to `POST /api/budget-method/initialize` (same
  gating + stable codes as `POST /api/onboarding/method`:
  `method_unavailable`, `method_locked`, `already_complete`) which audits
  `budget_setup.migration_initialized` so migration starts are
  distinguishable from new-user onboarding. Completion through any method's
  complete route stamps `profiles.setup_completed_migration = 1` for
  prompted users only (`recordMigrationCompletionIfAny` — analytics-only
  column; the `budget_setup.completed` audit row carries `migration: true`).
  Neither profile column is in the middleware KV profile cache — no
  invalidation needed on these writes.
- **The migration never auto-creates setup rows.** The daily cron check
  (`checkUsersWithoutBudgetSetup` in `src/workers/cron/cost-alerts.ts`)
  is visibility only: a daily `budget.users_without_setup` metric plus the
  standard once-per-month admin alert while active-subscription consumers
  without a setup row remain. Users migrate themselves via the interstitial.
- **Budget methods are first-class.** All budget-method features MUST branch
  on the method ('plan_ahead' | 'zero_based' | 'fifty_thirty_twenty' |
  'custom' | 'pay_yourself_first' | 'envelope'). Never assume a method.
- **Every method honors the one-off flag (2026-06-12).** A transaction the
  user marks as a one-off (`transactions.excluded_from_rate = 1`) never
  counts against any method's categories/envelopes/buckets or
  available-to-spend pace. Every method spend aggregation
  (`computeZeroBasedSpendForUsers`, `computeFiftyThirtyTwentySpendForUsers`,
  `computeCustomSpendForUsers`, `computeEnvelopeSpendForUsers`, envelope
  `netSpendByMonthEnvelope` — the carry chain —
  `computePayYourselfFirstActivityForUsers`, `computeMonthActualsForUsers`)
  and the custom AI recategorize candidate scan use
  `budgetSpendExclusionClause` (`lib/categories/system.ts`) — the
  transfer-exclusion clause plus `excluded_from_rate = 0` — never bare
  `transferExclusionClause`. One-off transactions therefore also don't
  appear in the methods' unmapped-review lists (same behavior as
  transfers). Spending charts/analytics/cash-flow and income aggregations
  still count one-offs. **Envelope exception — "explicit mapping wins"
  (2026-06-16):** `computeEnvelopeSpendForUsers` /
  `netSpendByMonthEnvelope` apply the exclusion ONLY to the UNmapped review
  queue. A transaction the user EXPLICITLY mapped to an envelope counts
  toward it regardless of `kind` or the one-off flag — otherwise a
  saving/investing envelope (its mapped transfers are `kind='transfer'`)
  would always read $0 and the mapped row would silently vanish from both
  the spend total and the review queue. The exclusion still decides which
  UNmapped rows auto-surface for assignment (never transfers/one-offs — that
  was the 2026-06-12 AI mis-mapping incident). Envelope nuance: flipping the
  flag on a past month's transaction does NOT recompute materialized
  `carry_in` snapshots (surfaced, never auto-healed). Transfers need no per-method handling at
  all — `kind='transfer'` categories are excluded by the same clause; PYF
  savings-transfer DETECTION is the one place transfers are signal, and it
  deliberately reads raw inflows.
- **Income resolution is centralized (2026-06-12).** Every method budgets
  against ONE effective monthly income, resolved at READ time by
  `lib/budget-methods/income.ts`: the declared profile take-home
  (`profiles.monthly_income_cents`, Settings → "Monthly Take-Home Income")
  WINS when set; the setup's own `budget_setup.monthly_income_cents`
  (entered during onboarding) is the fallback. **For households the
  effective income is the SUM of every member's declared take-home**
  (members with NULL/≤0 contribute nothing; any one positive value
  activates profile sync for the whole budget). Because resolution is
  read-time, a profile edit or household membership change flows into
  every surface immediately — there is no sync hook to call and none to
  forget.
  - `dbGetBudgetSetup` applies the overlay itself (and so does the coach
    roster's batched read in `lib/budget-methods/coach-summary.ts` via
    `resolveProfileTakeHomeForUsers`): `BudgetSetupRow.monthlyIncomeCents`
    is always the EFFECTIVE income, `incomeSource` says which side won
    ('profile' | 'setup' | null). Derived method_data VIEWS that depend on
    income are recomputed in the overlay (PYF `savings_target_cents` when
    percentage-based + `available_to_spend_cents`; envelope
    `unfunded_income_cents` = income − funded total). The STORED row keeps
    whatever income the user entered — the overlay never writes.
  - **Envelope:** the effective income is the monthly funding pool the
    envelopes allocate from; unfunded = effective income − Σ funding.
  - **Editors:** when `incomeSource === 'profile'`, the budget income card
    (web /app/budget + mobile Budget targets → Income) renders read-only
    pointing at the profile in Settings, and `PATCH
    /api/settings/budget/income` rejects with stable code `income_synced`
    (the write would be shadowed). The profile take-home itself is edited
    on web Settings and the mobile Profile screen (REST: `PATCH
    /api/profile` `monthlyIncomeCents`).
  - **Onboarding:** the income step prefills from the resolved effective
    income (setup-state GETs + the web flow pages fall back to
    `resolveProfileTakeHomeCents` when no setup row exists yet) and renders
    READ-ONLY with a "synced from your profile" note when profile-synced
    (`incomeSyncedFromProfile` on the setup-state responses) — the step
    still POSTs the synced value so the stored row matches. This keeps the
    zero-based/custom completion checks (assigned == income) consistent
    with what every other surface displays.
  - **The `/app` dashboard hero applies the same overlay (2026-07-01,
    BUD-1).** `app/(app)/app/page.tsx` reads `budget_setup` with an inline
    SQL query (rather than calling `dbGetBudgetSetup`) ONLY because the
    gap-review banner needs the RAW `method_data` string, which the shared
    helper doesn't expose — but it now runs that raw row through
    `applyProfileTakeHome` before use, so `monthlyIncomeCents` and the
    derived PYF `available_to_spend_cents`/Plan-Ahead figures the hero
    renders are the same EFFECTIVE values `/app/budget` and the
    threshold-alert push read via `dbGetBudgetSetup`. Before this fix the
    hero read the raw stored income while every other surface read the
    overlay — a profile-synced household could see the PYF hero and its own
    deep-linked pace alert disagree. The RAW `method_data` string is used
    ONLY to feed the gap-review banner (which needs the unparsed
    `gap_review_from`/`gap_review_to` marker, not the parsed method view);
    every income-derived figure comes from the overlaid `setup`.
- **Method resolution is centralized for ROUTING/GATING decisions (narrowed
  2026-07-01, BUD-4).** Any code path deciding WHICH method a client is on —
  which dashboard to render, which setup flow to route into, which method's
  write/validation rules apply — MUST use `resolveClientBudgetMethod` /
  `resolveClientBudgetMethodDetailed` (`lib/budget-methods/resolve.ts`), never
  re-derive it by reading `budget_setup.budget_method` directly, because the
  resolved method considers coach overrides (a raw read would disagree with
  every other surface whenever an override applies). This does NOT forbid
  reading `row.budget_method` off an ALREADY-RESOLVED/already-fetched
  `budget_setup` row for **display** (e.g. a badge, an audit-log field, an
  analytics label) or for logic that only concerns that owner's OWN row
  in isolation (e.g. `safe-to-spend`'s PYF branch on the setup row it just
  loaded) — those are not routing decisions and don't need the override
  logic. When genuinely unsure whether a read is "routing" or "display,"
  prefer the resolver; it's never wrong, just occasionally redundant. Order:
  1. `coach_connections.budget_method` (per-client override; also stamped at
     invite redemption when the coach's method wins),
  2. `budget_setup.budget_method` (the client's own row, complete OR in
     progress — sits above the coach default so default changes never
     cascade, and a disconnected client keeps budgeting the same way),
  3. `coach_settings.default_budget_method` (only when `allow_client_choice`
     is OFF — when ON the default is a picker recommendation, not an
     assignment),
  4. `null` → the method picker.
- **Coach default changes do NOT cascade.** Existing clients (any
  budget_setup row, even mid-onboarding) keep their method; only new invites
  and new direct connections inherit the new default. Invites SNAPSHOT the
  coach's settings at creation (`client_invitations.budget_method` +
  `allow_client_choice`).
- **A household shares ONE budget — the budget view is resolved first
  (Gap 2).** `getBudgetView` / `getBudgetOwnerId`
  (`lib/budget-methods/household.ts`) decide WHOSE `budget_setup` + method
  tables a viewer reads, before any method logic runs (the resolver calls it
  internally). Rules, in order: (1) solo users and household owners view
  their own budget; (2) a household member WITH their own active setup keeps
  it (joining never silently swaps a dashboard); (3) a member with NO active
  setup whose owner HAS one follows the owner's budget — "partner view";
  (4) neither has one → own (the member may onboard).
  - **Partner view is read-plus-categorize.** Method summaries
    (`/api/zero-based/summary`, `/api/fifty-thirty-twenty/summary`,
    `/api/custom/summary`), the `/app` method dashboards, `GET
    /api/budget-method`, and the settings card resolve the budget OWNER for
    the structure (setup, buckets, targets, learned rules/links). The picker,
    method-defining writes, and goal/debt auto-apply are owner-scoped.
  - **Method SPEND is HOUSEHOLD-scoped (2026-06-28).** The buckets are the
    owner's, but every method's *spend* sums the WHOLE household — both
    spouses' own-account transactions — so the method dashboard reconciles
    with the household-scoped hero/analytics (the prior owner-only spend made
    a partner's own-linked-account spend invisible in the buckets). Mechanics:
    `compute*SpendForUsers(scope.userIds)` + a per-method `merge*` helper
    (sum by bucket/category id, concat unmapped, union sources, sum counts);
    `scope = getHouseholdReadScope`. **Invariant — partner mappings reference
    the OWNER's bucket ids, stamped under the TRANSACTION owner's `user_id`:**
    the lazy AI pass maps each member's unmapped spend against the owner's
    buckets using the owner's rules/links, but writes the mapping row under
    that member (the spend read keys on `(user_id, transaction_id)`, so an
    owner-stamped row would orphan a partner's transaction). The lazy mapper
    (`mapUnmapped*`) and the rule/link helpers (`applyMappingRules`,
    `applyCategoryLinks`, `dbLearnMappingRuleAndBackApply`) take a
    `writerId`/`txnOwnerId` (defaults to the owner — solo/owner unchanged);
    they read the rules table under the owner but the LEDGER under the
    transaction owner. Manual mapping writes (`POST /api/*/mappings`, the
    transactions-page recategorize, the PYF flag) resolve the transaction's
    owner within the household (`resolveHouseholdTxnOwner`) and stamp the row
    under it; bucket validation stays owner-scoped. Income is already
    household-summed via the take-home overlay — never re-sum it. **Reads
    mirror the same split (2026-07-08):** `resolveTransactionMappings`
    ([lib/budget-methods/mapping.ts](../lib/budget-methods/mapping.ts)) — the
    per-transaction display-chip + Vectorize-embedding resolver — reads
    STRUCTURE (buckets / custom snapshot) under `getBudgetOwnerId` but the
    MAPPING ROWS across `getHouseholdReadScope().userIds`, so a partner's
    own-stamped mapping row resolves its chip/embedding instead of coming back
    empty (mirrors `compute*SpendForUsers`); it was the one read path that had
    been documented but not wired household-aware. **v1
    limitation:** bucket→goal/debt auto-apply (`target-links.ts`) stays
    owner-scoped, so a partner's own transaction counts in the bucket but does
    not auto-credit a linked goal/debt. Single-subject callers (coach detail,
    AI summaries) use the `household*` convenience wrappers
    (`householdZeroBasedSpend`, `householdMonthActuals`, etc.). The coach
    roster/web dashboard expand each client to their household and attribute
    member spend back to the client card.
  - **Method-DEFINING writes are owner-only** — method change/restore/
    initialize, the method picker POST, and every onboarding write route
    return 403 with the stable code `owner_only` (`requireBudgetOwner` /
    `ownerOnlyGuard`) for a partner-view caller; the picker PAGE redirects
    partners to `/app`. `resolveClientBudgetMethodDetailed` forces
    `allowClientChoice = false` in partner view.
  - **Partner-view UI must say whose budget it is.** `/app` shows the
    "You're viewing [owner]'s budget" banner; the settings card shows the
    "managed by [owner]" message (wire fields `isSharedBudget` +
    `sharedBudgetOwnerName` on `BudgetMethodSettingsResponse`, `.optional()`
    for older app builds).
  - **One coach card per household.** The coach roster (web dashboard +
    `GET /api/coach/clients`) carries `household { hasPartner, partnerName }`
    and renders a "Household" badge; `createCoachInvitation` blocks inviting
    a person whose household already contains an active client of that coach
    (reason/stable code `household_partner_of_client`).
- **All six methods are LIVE — the rollout flags are GONE (Sprint 5).** The
  `flag:budget_methodology_*` KV kill-switches and their checks were removed;
  do not add new feature flags for budget-method features. Access control is
  `coach_settings.allow_client_choice` + `coach_connections.budget_method`
  where needed.
- **Active setup = `budget_setup WHERE archived_at IS NULL AND cancelled_at
  IS NULL` (Sprint 5 + Gap 5).** Every user-visible `budget_setup` read MUST
  carry both filters — archived rows are historical setups from method
  changes; `cancelled_at` (migration 0092) marks a setup belonging to a
  cancelled subscription (preserved, restorable for 12 months, see
  Cancellation below) and must never appear in active views (dashboard,
  coach rollups, onboarding resume, completion stamps). Both stamps can
  coexist (a user who changed method, then cancelled). One current row per
  user is enforced by the partial unique index `idx_budget_setup_active_user
  (user_id) WHERE archived_at IS NULL` — a cancelled row still OCCUPIES that
  slot (deliberate: nothing can create a second setup while cancelled), so
  SLOT-management writes (`dbUpsertBudgetSetup`'s
  `ON CONFLICT(user_id) WHERE archived_at IS NULL`, `changeBudgetMethod`'s
  active-row lookup) filter on `archived_at` only; they're unreachable by
  cancelled (gated-out) users anyway.
- **Cancellation stamps, never deletes (Gap 5).** On
  `customer.subscription.deleted`, `applyCancellationLifecycle`
  (`lib/billing/cancellation-lifecycle.ts`) sets `cancelled_at` on the
  current setup, snapshots the method to `profiles.last_active_method` (read
  by `/app/reactivate` + the dashboard welcome-back banner), and leaves
  every method raw-data table intact. Reactivation within 12 months clears
  `cancelled_at` (pure un-cancel); past 12 months the row is archived with
  `archived_reason = 'expired'` and the user re-onboards fresh. Full flow:
  [specs/subscriptions-and-billing.md](subscriptions-and-billing.md).
- **Method changes archive, never delete (Sprint 5).** A change stamps
  `archived_at` + `archived_reason` ('method_change' for client-initiated,
  'coach_reset' for the coach forceReset, 'abandoned' for the incomplete
  attempt replaced by a restore; 'user_request' reserved) on the active row,
  appends a `budget_method_history` row, and creates a fresh incomplete row
  for the new method — atomically (`changeBudgetMethod` in
  `lib/budget-methods/method-change.ts`, the shared orchestrator for both
  the consumer route and the coach forceReset). The method's raw-data
  tables (fixed_bills, sinking_funds, zero_based_categories,
  fifty_thirty_twenty_categories, custom_method_client_setup, mappings) are
  NEVER touched by a change. Hard deletes on `budget_setup` are forbidden.
- **Restore is an un-archive operation (Sprint 5).** It clears `archived_at`
  on the target row and archives the current incomplete row as 'abandoned';
  everything keyed to user_id comes back because it was never deleted. Only
  setups archived by a CLIENT change (`archived_reason = 'method_change'`)
  AND completed are restorable — restoring a 'coach_reset' is blocked (403
  `not_restorable`; it would bypass the coach's decision), and incomplete
  archived setups never produce an offer (restart clean instead). Restore
  also requires the active setup to be incomplete (409 `already_complete`)
  and on the same method (400 `method_mismatch`). Setups archived more than
  **12 months ago are expired** (Gap 7, `RESTORE_MAX_AGE_DAYS` in
  lib/budget-methods/method-change.ts): `findRestorableSetup` excludes them
  (no restore offer — "start fresh" is the only path) and a direct restore
  POST returns 403 with the stable code `setup_expired` (the offer UI swaps
  to the `SetupExpired` state if the page sat open across the boundary). A
  CUSTOM restore whose
  snapshot references buckets the coach has since removed from the live
  template returns 409 `stale_buckets` (stale bucket names in `issues`) until
  the client acknowledges with `force: true` (Gap 11) — the restore then
  proceeds (the snapshot is self-contained; stale buckets keep working) and
  is audited as `budget_setup.restored_with_stale_buckets` with the names in
  the metadata.
- **`budget_method_history` is append-only.** One row per change; restores
  record `from_method = NULL`. Never update or delete rows — it is the
  complete record for support, analytics, and the restore offer.
- **Gap-period transactions are flagged, never remapped (Sprint 5).**
  Transactions dated between the archive and the restore are mapped (if at
  all) under the abandoned method's tables; the dashboards ignore them. The
  restore stamps `gap_review_from`/`gap_review_to` into the restored row's
  method_data (unknown keys — the per-method zod parsers strip them
  harmlessly) and the dashboard shows a dismissible "needs review" hint
  (`gapReviewHintKey`, per-restore dismissal).
- **Self-serve change is gated by `allow_client_choice` (Sprint 5).** A
  coached client whose coach has choice OFF gets the coach-managed message
  ("bring it up in your next session" — no button, no ticket) and the API
  rejects with the stable code `coach_controls_method` (403). The rejection
  is EXPECTED behavior — never logged to Sentry, but audited as
  `method_change.blocked_by_coach` (Gap 7) so support can see repeated
  attempts against a coach-managed method. A flip to OFF
  after a completed change never reverts it — only NEW attempts are blocked.
  Other stable codes: `same_method`, and restore's `not_found` /
  `not_restorable` / `setup_expired` / `method_mismatch` /
  `already_complete`. The full code constants live in
  `lib/api/errors.ts` (`METHOD_ERROR_CODES`) with the Zod schema for the
  `{ error, code?, issues? }` wire shape.
- **Coach visibility on client changes (Sprint 5):** the change flags
  `coach_connections.method_changed_at` + `method_changed_reviewed = 0`
  (roster banner "changed methods on [date] — review recommended", dismissed
  via `POST .../acknowledge-method-change` → reviewed = 1) and emails the
  coach (`sendClientMethodChangedEmail`, fire-and-forget). A disconnect
  doesn't clear the flag — it survives for a reconnect.
- **Custom has a SECOND availability gate:** beyond the flag, a client can
  be onboarded onto (or defaulted/assigned to) custom only when their coach
  has an ACTIVE `custom_method_templates` row
  (`coachHasActiveCustomTemplate` / `customAvailableForClient`). No coach or
  no active template → the picker shows custom as unavailable and
  `/app/onboarding/custom` redirects to the method picker; the API rejects
  with `method_unavailable` / `no_coach_template`.
- **Locked custom cards explain WHY (Gap 8).** `customAvailabilityForClient`
  distinguishes the two failure modes with stable wire values mobile branches
  on: `requires_coach` (no active coach connection) vs `no_coach_template`
  (coached, but no active template). The picker GET (`/api/onboarding/method`),
  the welcome-back interstitial, and the settings change panel carry it as
  `unavailableReason` (`.optional()` on the wire); the locked card renders
  non-selectable with a lock icon and the matching copy ("Custom budgeting
  requires a coach…" / "Your coach hasn't set up a custom template yet…").
  Server-side guards remain in the select/initialize/change POSTs regardless
  of what the UI shows.
- **Per-transaction method context resolves through
  `resolveTransactionMappings`** ([lib/budget-methods/mapping.ts](../lib/budget-methods/mapping.ts),
  Gap 9): plan_ahead infers "Fixed bills" vs "Day-to-day" by normalized-
  merchant match against `fixed_bills` (the dashboards' rule); the other
  three methods read their mapping tables; custom bucket names come from the
  SNAPSHOT (archived buckets still resolve). Consumers: the Vectorize
  embedding metadata + method-scoped semantic search — full contract in
  [specs/ai-features.md](ai-features.md). Mapping writes (manual pill, AI
  passes, override-recat) refresh the embedding metadata via
  `refreshTransactionEmbeddings` (best-effort, fire-and-forget); method
  change/restore re-indexes the user's FULL history via a durable queue job
  (Gap 11): `enqueueVectorizeReindex` ([lib/budget-methods/reindex.ts](../lib/budget-methods/reindex.ts))
  sends a `vectorize_reindex_user` message on PLAID_QUEUE; the consumer
  re-stamps ≤ 50 rows per delivery (id-ordered cursor), re-enqueues itself
  until a short batch, tracks progress in KV
  (`vectorize_reindex_progress:<userId>`, 24h TTL, deleted on completion),
  and emits a `vectorize_reindex_completed` metric. A failed batch retries
  with the same cursor (idempotent upserts). Enqueue failures are logged and
  swallowed — search-metadata staleness never fails a method change.
- **Methodology-neutral UI language by default.** Client-facing copy says
  "your budget", "your setup", "your plan". Method-internal terms are fine
  inside that method's own flows. The trademarked name "Plan Ahead Method"
  (Financial Coach Academy) MUST NOT appear in client-facing UI or email.
  Picker/settings cards use the shared `BUDGET_METHOD_INFO` copy
  ("Three Buckets", "Zero-based", …).
- **`method_data` JSON column pattern.** Method-specific fields live in
  `budget_setup.method_data` — Plan Ahead: `daytoday_budget_cents`,
  `fixed_total_cents`, `sinking_total_cents`; zero-based summary stats:
  `category_count`, `income_assigned_cents` (the categories themselves are
  rows in `zero_based_categories`); 50/30/20: `needs_target_pct`,
  `wants_target_pct`, `savings_target_pct`. Parsed tolerantly
  (`parseMethodData` / `parseZeroBasedMethodData` /
  `parseFiftyThirtyTwentyMethodData`): missing/corrupt fields read as 0 (or
  the classic 50/30/20 defaults), never throw. Custom: `template_id` +
  `bucket_count` (`parseCustomMethodData`; the bucket structure itself lives
  in `custom_method_client_setup.template_snapshot`). `dbUpsertBudgetSetup`
  merges patches over the RAW stored JSON so one method's writes never
  inject another method's fields.
- **50/30/20 percentages are INTEGERS summing to exactly 100.** The sliders
  redistribute proportionally with a rounding fix-up
  (`lib/budget-methods/fifty-thirty-twenty/percentages.ts`); the API rejects
  any other sum with the stable code `percentages_invalid` (percentages
  route AND the complete route re-check). No float arithmetic at the API
  boundary — `Math.round()` before persisting.
- **50/30/20 dollar targets are DERIVED at read time** —
  `fiftyThirtyTwentyTargetCents(monthly_income_cents, pct)` — and never
  stored, so an income change recomputes them everywhere instantly. Null
  income → null targets (UI shows percentages only; the over-budget status
  check is skipped).
- **50/30/20 mapping is bucket-first.** `fifty_thirty_twenty_mappings`
  (UNIQUE user_id+transaction_id) assigns a transaction to one of the three
  buckets; `category_id` is an optional soft link to the user's example
  categories (ON DELETE SET NULL) — a transaction with a bucket but no
  category still counts toward the bucket's actual. Manual always wins (AI
  inserts `INSERT OR IGNORE`; manual upserts over AI). AI mapping is LAZY on
  the summary read with the same caps + 0.7 confidence threshold as
  zero-based, via the method's own prompt file
  (`lib/budget-methods/fifty-thirty-twenty/{categorize,prompts}.ts`); an
  unknown category_id from the model degrades to bucket-only.
- **50/30/20 has a pre-AI static PFC pass (migration 0141, 2026-07-21) — the
  ONE method with this lever.** `lib/budget-methods/fifty-thirty-twenty/
  pfc-mapping.ts` maps Plaid's `personal_finance_category` primary/detailed
  (persisted on `transactions` by migration 0140, read lazily at summary
  time since sync time has already passed) to `needs`/`wants` ONLY — never
  `savings`, which needs more context than a bare PFC code can reliably give.
  `categorize.ts`'s `mapUnmappedToBuckets` applies it, after rules/links and
  BEFORE the AI batch, ONLY when Plaid's own `personal_finance_category.
  confidence_level` is `VERY_HIGH` (the most conservative gate — a wrong
  50/30/20 bucket is less correctable today than a wrong system category,
  which at least gets a "make this a rule" pill), skipping the model call
  entirely for that transaction and inserting `source='pfc'` (new CHECK
  value, `fifty_thirty_twenty_mappings.source IN ('manual','ai','rule',
  'pfc')`). Runs even for AI-opted-out users, same as rules/links — no model
  call involved. **`zero_based`/`envelope`/`custom` do NOT get this lever** —
  their buckets are user-defined (no fixed taxonomy), so there's no static
  target to map a PFC code onto the way there is for 50/30/20's fixed three
  buckets or the general category flow's fixed system categories
  ([lib/categories/pfc-mapping.ts](../lib/categories/pfc-mapping.ts)). This
  is an intentional scope boundary, not a gap.
- **Custom clients run on a TEMPLATE SNAPSHOT, never the live template.**
  Completing custom setup copies the coach's template + non-archived buckets
  into `custom_method_client_setup.template_snapshot` (JSON, zod-validated by
  `templateSnapshotSchema`). Every client surface — dashboard, AI mapping,
  AI summaries, coach detail — reads the snapshot, so a coach editing their
  template never changes an existing client's structure. The ONE cascading
  field is `color_ramp`: purely visual, read live by id
  (`bucketsWithLiveColors`) when the bucket still exists on the template.
- **Snapshot divergence is SURFACED, never auto-healed (Gap 11).** Each
  snapshot bucket carries `origin` ('template' = copied from the live
  template; 'override' = added by a per-client override and existing ONLY in
  the snapshot — pre-Gap-11 snapshots parse as 'template'). A bucket is
  STALE when it's template-origin, active in the snapshot, and no longer an
  active bucket on the live template (`staleSnapshotBuckets` /
  `validateSnapshotIntegrity` in
  [lib/budget-methods/custom/snapshot-validation.ts](../lib/budget-methods/custom/snapshot-validation.ts)).
  Override-origin and snapshot-archived buckets are never stale. Consumers:
  the custom dashboard summary carries `staleBucketCount` (`.optional()` on
  the wire) and the dashboard renders an informational amber banner when
  > 0 — the dashboard is NEVER blocked, no auto-remap, no auto-resnapshot
  (re-running setup would wipe per-client overrides); and the restore
  endpoint's `stale_buckets` acknowledgement (see the restore invariant).
- **Per-client override rewrites the snapshot for THAT client only**
  (`POST /api/coach/clients/[clientId]/custom-template-override`). The
  global template is untouched. Removed buckets with mappings stay in the
  snapshot as `archived` ("Archived bucket" label); the client's personalized
  targets survive except for buckets whose target definition the coach
  changed (those rows are cleared so the new coach target takes effect).
  Side effects: the last 30 days of NON-manual mappings are recategorized
  against the new buckets (fire-and-forget, written as
  `source='override-recat'`, historical mappings never deleted) and the
  client is emailed (`sendClientTemplateUpdatedEmail`). Audit:
  `coach.custom_method.client_override` with the bucket-level diff.
- **Custom buckets are archived, never deleted, once mapped OR targeted
  (Gap 11).** The global template save soft-archives (`is_archived`) any
  removed bucket that `custom_method_mappings` OR
  `custom_method_bucket_targets` references (the per-client override does the
  same for mapped buckets via snapshot `archived`); only buckets nothing
  references hard-delete. Removing a bucket clients actively use is a
  two-step confirm: the first template POST returns 409 `buckets_in_use`
  with per-bucket distinct-client counts in `issues`
  (`removedBucketsInUse`); re-POSTing with `acknowledge_removals: true`
  proceeds and the acknowledgement is recorded in the audit metadata.
  Buckets in use by zero clients remove silently. Archived buckets render
  with an "Archived bucket" label and are excluded from new snapshots, AI
  mapping, and the assignable pill list.
- **Custom bucket ids are STABLE across edits.** The builder round-trips
  bucket ids; the save matches by id (mappings + client targets stay
  attached); payload buckets without an id are inserts.
- **Custom effective targets:** the client's personalized
  `custom_method_bucket_targets` row wins; otherwise derive from the coach's
  bucket (`fixed_amount` cents, or `percentage × monthly_income_cents`,
  derived at read time — never stored); untargeted buckets without a
  personal target have no target. Allocation rule at completion: all buckets
  targeted → targets must sum EXACTLY to income (`allocation_mismatch`);
  any untargeted bucket → positive remainder allowed (the dashboard's
  "unallocated" virtual bucket), over-allocation rejected.
- **Custom AI mapping is fully dynamic per client** — the prompt lists the
  SNAPSHOT buckets' names + descriptions + example transactions, and the
  guided-JSON response format enum-constrains `bucket_id` to the client's
  real bucket ids (`lib/budget-methods/custom/{categorize,prompts}.ts`).
  **Confidence threshold 0.7 default, 0.8 when the chosen bucket has NO
  example transactions** (less context → demand more certainty). Below
  threshold → unmapped for manual review; near-misses (within 0.05) are
  logged (`near_threshold_discard`, no PII) as threshold-tuning data.
  Manual always wins; lazy mapping on the summary read (`?map=0` skips).
- **Custom AI summaries reference buckets by their coach-given names.**
  The four generators in `lib/ai/summaries/custom/` feed bucket name +
  description + examples into the prompt; a bucket with neither description
  nor examples is referenced by NAME ONLY and the model is told not to
  assume what it represents. Never another method's vocabulary.
- **Method-aware AI summaries route through `lib/ai/summaries/` ONLY.**
  Session prep, spending summary, anomaly narration, and re-engagement copy
  resolve the client's method and dispatch to
  `lib/ai/summaries/<method>/`; output shapes are method-agnostic; any UI
  showing a routed summary shows a method badge (the session-prep slide-over
  badge). Full contract: [specs/ai-features.md](ai-features.md).
- **One `budget_setup` row per user** (UNIQUE user_id); all writes via
  `dbUpsertBudgetSetup`.
- **The zero-based invariant: assigned == income, exactly.** The categories
  save and the completion both verify `SUM(monthly_budget_cents) ===
  monthly_income_cents`; violation returns the stable code
  `income_mismatch` (never rename — clients branch on it). Other stable
  codes: `income_missing`, `method_unavailable`, `method_locked`,
  `already_complete`, `category_not_found`.
- **Zero-based transaction mapping**: `zero_based_transaction_mappings`
  (UNIQUE user_id+transaction_id) with `source` 'manual' | 'ai' | 'rule'.
  Manual always wins (AI inserts are `INSERT OR IGNORE`; a manual assign
  upserts over an AI row). AI mapping is LAZY — triggered by the dashboard
  summary read, capped (≤100 txns/call, 20/batch), under `withAiBudget`-
  style global budget guards, via Workers AI guided-JSON
  (`lib/budget-methods/zero-based/{categorize,prompts}.ts`). **Confidence
  threshold 0.7**: below it the transaction stays unmapped for manual
  review; at/above it is written as `source='ai'` so coaches can tell
  model-assigned from user-confirmed. **The prompt always offers an
  explicit `"none"` abstain option** (zero-based, envelope, custom — NOT
  50/30/20, whose three buckets are exhaustive by design): the model is
  told never to force a transaction into the closest match (bank/credit-
  card payments, transfers, anything unrelated to every name → `"none"`),
  and the categorizer reads `"none"`/unknown ids as unmapped. Confidence
  alone is NOT a sufficient abstain channel — small models are
  systematically over-confident on forced picks (the 2026-06-12 envelope
  incident: a $570 bank payment mapped to "Internet" at ≥0.7, prompt v1).
  Workers AI prompts are versioned PER
  METHOD — one template file per method, never a mega-prompt that branches.
  The model call + response parsing are method-agnostic and SHARED
  (`lib/budget-methods/categorize-shared.ts`, all four AI-mapping methods):
  responses are gateway-cached 7 days keyed on the prompt, so an
  unparseable response is retried ONCE with the cache bypassed — without
  that, one truncated/malformed output gets cached and replayed on every
  dashboard load, wedging the batch for the full TTL (the 2026-06-12
  envelope `ai_confidence_degradation` incident). Output budget is sized
  for UUID-dense rows (`MAPPING_MAX_TOKENS`); errors log shape-only
  descriptors, never model output (financial PII).
- **Merchant mapping rules run BEFORE the AI pass** (migration 0097,
  2026-06-12). Every MANUAL mapping assignment implicitly learns a
  merchant→target rule (`method_mapping_rules`, last-write-wins per
  merchant key) and back-applies it to the owner's other CURRENT-MONTH
  charges; each `mapUnmapped*` entry point replays rules deterministically
  first (writing `source='rule'`, no model call — works for AI-opted-out
  users too) and sends only the remainder to the model. Historical months
  are never back-applied (closed envelope carry math must not shift), and
  a rule whose target is soft-deleted/archived is a NON-match that falls
  through to AI — never auto-deleted. Full semantics: §Mapping rules.
- **Category links run between merchant rules and AI** (migration 0098,
  2026-06-12): an EXPLICIT ledger-category→bucket link ("Always put Dining
  in Eating out", offered after a manual assign — never learned silently)
  makes the category dropdown carry the bucket assignment too, on both
  category-change write paths and in the lazy pass. The single-dropdown
  unification. Full semantics: §Category links.
- **Method-specific dashboards/components live in
  `components/dashboard/<method>/`** (zero-based:
  `components/dashboard/zero-based/ZeroBasedDashboard.tsx`, rendered on
  `/app` when the setup row is zero_based + complete). Don't put
  method-specific logic in shared components. Plan-ahead is the one method
  without a self-fetching dashboard component — `/app` (and `/app/budget`)
  render its `PlanAheadBucketBand` plan band from the setup row directly
  (mobile mirror: the `MethodSection` plan_ahead case; the classic envelope
  view stays alongside it as the method's day-to-day surface).
- **Dashboard transaction feeds render collapsed (2026-07-13).** The three
  feed-bearing method dashboards (50/30/20, custom, PYF — web AND mobile)
  show the 5 most recent rows (`FEED_COLLAPSED_ROWS`, matching the skeleton
  convention) behind a "Show all this month (N)" expander, with a "View all
  transactions" link to the full ledger page — never the whole month feed
  inline (the summary APIs cap at 25/month; the dashboard is not the ledger).
  Shared helpers: `collapseFeed`/`FeedFooter` in
  `components/dashboard/MethodDashboardCard.tsx` (web) and
  `mobile/components/method-dashboard/FeedFooter.tsx` (mirror). PYF pins
  flagged rows past the fold while collapsed — flagging is the feed's one
  per-transaction action and the transactions page has no flag affordance,
  so a coach-review flag must never hide behind the expander. Per-row
  dismiss is deliberately NOT offered (it would be meaningless state — the
  feed is month spend, which feeds the method numbers).
- **Three-bucket color palette is method-specific.** Teal = fixed bills,
  amber = day-to-day, coral/rose = sinking funds — Plan Ahead only. The
  zero-based views use semantic status colors (emerald under / amber 80–100%
  / rose over), not a reuse of the bucket palette.
- **Status ladder** (`computeBudgetSetupStatus`, exact order):
  `not_started` (no row) → `in_progress` (row, `completed_at IS NULL`) →
  `over_budget` (Plan Ahead: month's day-to-day actual >
  `daytoday_budget_cents × 1.05`, skipped at target 0; zero-based: any
  category's month spend > its budget; 50/30/20: any bucket's month spend >
  its derived $ target × 1.05, skipped when income is null; custom: any
  bucket's month spend > its effective target × 1.05, untargeted buckets
  never count; envelope: any envelope's net month spend > (funded +
  carry_in) × 1.05 — the roster computes it via
  `buildEnvelopeMonthOverview` and passes `envelopesOverBudget`) →
  `needs_attention` (any sinking fund `updated_at` ≥ 30 days
  old, OR last transaction ≥ 14 days old or none ever) → `on_track`.
- **Coach surfaces are read-only on setup data, with ONE sanctioned
  exception:** the explicit method change with `forceReset` on
  `POST /api/coach/clients/[clientId]/budget-method`. As of Sprint 5 it uses
  the same archive-and-replace orchestrator as the client flow
  (`changeBudgetMethod` with reason 'coach_reset', changed_by 'coach'): the
  old setup row is ARCHIVED (not wiped in place) and a fresh incomplete row
  is created, while `fixed_bills` / `sinking_funds` /
  `zero_based_categories` rows are KEPT. It is audit-logged
  (`coach.client.budget_method.updated`) + coach_access_logged, and emails
  the client (`sendClientSetupResetEmail`). 'coach_reset' archives are NOT
  client-restorable. Without forceReset a method change touches only the
  connection override — the existing setup stays in place and only future
  setup flows use the new method.
- **All setup writes are audit-logged** (Sprint 1 actions plus
  `budget_setup.method.selected`, `budget_setup.zero_based_categories.saved`,
  `zero_based.mapping.saved`, `coach.settings.methodology.updated`,
  `coach.client.budget_method.updated`; Sprint 4:
  `coach.custom_method.updated`, `coach.custom_method.client_override`,
  `custom_method.mapping.saved`).
- **Roster wire contract:** `budgetSummary` stays `.optional()`; `planAhead`
  / `zeroBased` / `fiftyThirtyTwenty` / `custom` / `payYourselfFirst` /
  `envelope` sub-objects are present only for their own method.
- Sprint 1 invariants unchanged: setup-nudge KV rate limit (`rate_limited`),
  first-completion-only coach email (both methods' complete routes),
  day-to-day actual via `computeMonthActualsForUsers`, clean-replace screen
  saves.
- **Method data is covered by the legal docs + the data export.** The Privacy
  Policy (§2/§3/§8/§11) and Terms (§3 household, §5, §6, §13.1–13.2) disclose
  budget-setup data, method change history, AI use of setup data (incl.
  custom-template bucket names/descriptions in prompts), the coach
  method-reset write, and archive-on-change retention (versions bumped
  2026-06-11). All budget-method tables are in the self-serve data export
  (`lib/lifecycle/data-export.ts` TABLES, schema_version 3) — a new
  method-data table MUST be added there in the same change.

## Data model (`compound-core` 0083 + 0084 + 0086 + 0087 + 0088 + 0093; `compound-sessions` 0085)

- `budget_setup`, `sinking_funds`, `fixed_bills` — Sprint 1 (0083).
- `coach_settings` (0084) — coach_id UNIQUE FK profiles,
  `default_budget_method` (CHECKed, default 'plan_ahead'),
  `allow_client_choice` (0/1, default 0). Missing row reads as defaults.
  Since Gap 10 (0091) the row is pre-seeded at coach approval from the
  application's methodology answers (`coach_profiles.preferred_budget_method`
  / `preferred_allow_client_choice`; `ON CONFLICT DO NOTHING`, fallback
  `plan_ahead`/0). A `custom` preference seeds a `plan_ahead` DEFAULT — custom
  can't be a default before an active template exists; the coach onboarding
  checklist (specs/coach-platform.md) drives template creation, after which
  the coach flips the default themselves.
- `coach_connections.budget_method` (0084) — nullable per-client override.
- `zero_based_categories` (0084, + `deleted_at` 0094) — id, user_id, name,
  category_group, monthly_budget_cents, sort_order, deleted_at. Clean-replaced
  by the onboarding save (mappings cascade-delete with their category —
  intended pre-completion). Post-setup edits (Gap 13) operate on individual
  rows and SOFT-delete (`deleted_at`) so mappings survive; every category
  read filters `deleted_at IS NULL`, and the spend aggregation treats a
  transaction mapped to a deleted category as unmapped (needs review).
- `zero_based_transaction_mappings` (0084) — transaction_id is the LEDGER
  row id (cross-DB, app-enforced); category_id FK with CASCADE; UNIQUE
  (user_id, transaction_id).
- `client_invitations.budget_method` + `allow_client_choice` (0085,
  compound-sessions) — snapshot at invite creation.
- `fifty_thirty_twenty_categories` (0086) — id, user_id, bucket (CHECKed
  needs|wants|savings), name, sort_order. Example categories: AI-mapping
  hints + optional sub-category labels, NOT envelope budgets. Clean-replaced
  by the onboarding save.
- `fifty_thirty_twenty_mappings` (0086) — transaction_id is the LEDGER row
  id (cross-DB, app-enforced); bucket CHECKed; category_id nullable FK with
  SET NULL; `source` 'manual' | 'ai' | 'rule'; UNIQUE (user_id,
  transaction_id).
- `custom_method_templates` (0087) — id, coach_id FK profiles, name,
  description, is_active. ONE active template per coach (partial unique
  index on coach_id WHERE is_active = 1).
- `custom_method_buckets` (0087) — id, template_id FK CASCADE, name,
  description, target_type (CHECKed fixed_amount|percentage|untargeted),
  target_value (cents / integer % / NULL), example_transactions (JSON string
  array — AI hints), color_ramp (design-system ramp key:
  teal|amber|coral|purple|pink|blue|green|gray), sort_order, is_archived
  (soft delete — see invariant).
- `custom_method_client_setup` (0087) — UNIQUE user_id, template_id FK,
  template_snapshot (JSON copy of template + buckets at setup/override
  time — the client's source of truth).
- `custom_method_bucket_targets` (0087) — UNIQUE (user_id, bucket_id);
  the client's personalized $ target per bucket. bucket_id is
  APPLICATION-ENFORCED (no FK — per-client override buckets exist only in
  that client's snapshot).
- `custom_method_mappings` (0087) — transaction_id is the LEDGER row id
  (cross-DB, app-enforced); bucket_id app-enforced (snapshot reason);
  `source` 'manual' | 'ai' | 'rule' | 'override-recat'; nullable
  `confidence`; UNIQUE (user_id, transaction_id).
- `method_mapping_rules` (0097) — merchant→target rules for the four
  mapping-based methods, keyed by the BUDGET OWNER's user_id + method.
  Dual merchant key mirroring `category_rules`: entity_id (+
  counterparty_entity_id, Plaid Enrich — preferred) with pattern_normalized
  + amount_cents fallback (amount bound only for payment-network wires).
  `target_id` is the method's own target (envelope_buckets.id /
  zero_based_categories.id / custom snapshot bucket id / the literal
  'needs'|'wants'|'savings') — cross-table, app-enforced. Two partial
  unique indexes (entity-keyed vs pattern-keyed rows are disjoint). See
  §Mapping rules.
- `budget_setup.archived_at` + `archived_reason` (0088, table rebuild) — the
  inline UNIQUE(user_id) became the partial unique index
  `idx_budget_setup_active_user (user_id) WHERE archived_at IS NULL`;
  archived_reason CHECKed 'method_change' | 'coach_reset' | 'user_request' |
  'abandoned'. Plus `idx_budget_setup_user` for archived-history lookups.
- `budget_setup.cancelled_at` (0092, table rebuild) — subscription
  cancellation stamp, orthogonal to archived_at; 'expired' added to the
  archived_reason CHECK (a cancelled setup that aged past the 12-month
  restore window at reactivation). Same migration adds
  `profiles.last_active_method` / `reactivated_at` / `reactivation_count`
  and `coach_connections.inactive_at` (client-cancellation soft-pause).
- `budget_method_history` (0088) — id, user_id FK profiles CASCADE,
  from_method (NULL on first setup and restores), to_method, changed_by
  (CHECKed 'user' | 'coach'), budget_setup_id (the row archived by the
  change, NULL if none). APPEND-ONLY.
- `coach_connections.method_changed_at` + `method_changed_reviewed` (0088) —
  the coach roster's "review recommended" banner state.
- `profiles.setup_prompted_at` + `setup_completed_migration` (0089,
  compound-core) — the existing-user migration's once-only interstitial stamp
  and the analytics flag distinguishing migration completions from new-user
  onboarding completions.

## Flows

**Method-aware entry.** Account-onboarding completion (`completeOnboarding`)
redirects consumers with incomplete budget setup to their resolved method's
flow, or `/app/onboarding/method` when nothing resolves. The picker page
itself redirects locked/already-chosen users straight into the right flow —
making it the universal "start/resume setup" entry that emails deep-link
(nudge + reset emails point at `/app/onboarding/method`). Each method page
redirects to the other flow if resolution disagrees.

**One continuous onboarding flow (2026-06-12).** The account wizard's last
step (Accounts) calls `completeOnboarding()` directly — there is no
intermediate "You're all set" celebration step; new users flow Welcome →
About you → Accounts → method picker → method setup without a visible seam.
The shared `OnboardingProgress` strip
(`components/onboarding/OnboardingProgress.tsx`, 5 phases: Welcome / About
you / Accounts / Budget method / Budget setup) renders above the wizard, the
picker, and each method flow — but on the picker + method pages ONLY for a
FIRST setup (`dbIsFirstBudgetSetup`: no archived `budget_setup` rows).
Method changes, coach resets, restores, and post-cancellation re-setups
reuse the same routes and MUST NOT show new-user chrome. The same
`firstSetup` flag switches each flow's summary screen into the flow-ending
celebration ("You're all set …" + dashboard-checklist pointer) — the
celebration lives at the TRUE end of onboarding, mirroring mobile's
`/onboarding/complete` screen.

Coaches and the admin may run personal budget setup like any consumer
(Compound is bundled with a coach subscription). The picker + the four
method pages share one role gate — `needsCoachPlanSelection`
(`lib/budget-methods/setup-access.ts`): only a coach with NO active coach
subscription is redirected to `/coach/onboarding` (plan selection),
mirroring the middleware's onboarding gate. A blanket coach|admin redirect
here previously dead-ended the admin's own budget setup at the coach client
list (fixed 2026-06-11).

**Method picker (`/app/onboarding/method`)** — card grid from
`BUDGET_METHOD_INFO`; unavailable methods render locked (lock icon +
reason-specific copy via `unavailableReason`, "Coming soon" fallback when no
reason is given); the coach's default is highlighted "Your coach recommends
this" when choice is allowed.
`POST /api/onboarding/method` validates availability + choice permission +
not-complete, creates the budget_setup row (completed_at NULL), audits.
**"Help me choose" mini-quiz** — a collapsible section inside `MethodPicker`
(`components/budget-methods/MethodQuiz.tsx`), so it only ever renders where
the picker itself renders (i.e. only when the user can actually choose —
`resolved.method` already redirected a coach-locked/completed user away
before the picker mounts). 3 questions, a fixed, ordered rule table in
`lib/budget-methods/quiz.ts` (`recommendMethod` — ​NO AI call, no scoring
model), never recommends `custom` (coach-template-only). The recommendation
card shows the method's name/description via `BUDGET_METHOD_INFO` (never a
hardcoded name) and a one-sentence, methodology-neutral "why"; its button
calls the same selection path as clicking that method's own card. Reused
as-is by the `/app/welcome-back` migration picker below (same `MethodPicker`
component, no separate wiring).

**Zero-based setup (`/app/onboarding/zero-based`)** — single client
component, 4 internal steps:
1. *Connect accounts* — same as Plan Ahead (skipped when a non-disconnected
   plaid_items row exists; skippable).
2. *Income* — `POST /api/onboarding/zero-based/income` (monthly take-home,
   ≥ $0.01).
3. *Categories* — suggested groups (Giving/Saving/Housing/Transportation/
   Food/Personal/Lifestyle) with default categories; toggle on/off, custom
   add, up/down reorder (sort_order), per-category budgets, running
   Income/Assigned/Remaining totals (green at 0, red when over). Continue
   disabled until balanced → `GET`/`POST /api/onboarding/zero-based/categories`
   (GET = resume).
4. *Summary* — grouped recap + coach badge →
   `POST /api/onboarding/zero-based/complete` (re-verifies the invariant,
   stamps completed_at, first-completion coach email) → `/app`.

**Zero-based dashboard** — `/app` renders `ZeroBasedDashboard` (self-fetch
`GET /api/zero-based/summary`) for completed zero-based users: income
progress ring (received vs expected), grouped category list with
budget/actual/remaining + status-colored bars, and the "Needs a category"
manual picker (`POST /api/zero-based/mappings`). The summary GET runs the
lazy AI mapping pass (`?map=0` skips it after a manual assign).
Reassigning dollars between categories mid-month is deferred (tracked in
mobile/docs/session-handoff.md).

**50/30/20 setup (`/app/onboarding/fifty-thirty-twenty`)** — single client
component, 5 internal steps (gated like the other flows + the 50/30/20 flag
for NEW entry; mid-setup users may continue if the flag flips off):
1. *Connect accounts* — same as the other methods (skipped/skippable).
2. *Income* — `POST .../income` (monthly take-home, ≥ $0.01).
3. *Percentages* — three sliders (integers, always summing to 100 via
   proportional redistribution), presets ("Classic 50/30/20", "Aggressive
   saver 60/20/20", "Debt focus 50/20/30", implicit Custom), live $ readouts
   derived from income, plain-language bucket helper copy →
   `POST .../percentages` (rejects non-100 with `percentages_invalid`).
4. *Category examples* — per-bucket default chips (8 needs / 7 wants /
   5 savings) the user can remove, add to, or move between buckets
   (dropdown) → `GET`/`POST .../categories` (GET = resume incl. saved
   percentages; ≥ 1 category required — they seed the AI mapper).
5. *Summary* — three target rings ($ centered, % below) →
   `POST .../complete` (re-verifies income + sum==100, stamps completed_at,
   first-completion coach email) → `/app`.

**50/30/20 dashboard** — `/app` renders `FiftyThirtyTwentyDashboard`
(self-fetch `GET /api/fifty-thirty-twenty/summary`) for completed 50/30/20
users: three bucket rings (outer ring = target, inner fill = actual progress,
status color green &lt;90% / amber 90–110% / coral &gt;110% of target), a stacked
actual-distribution bar ("am I balanced?"), and the recent-transaction list
with a colored bucket pill per row — changing the pill posts
`POST /api/fifty-thirty-twenty/mappings` (manual wins over AI). The summary
GET runs the lazy AI bucket-mapping pass (`?map=0` skips it after a manual
assign).

**Custom template builder (`/coach/settings/methodology/custom`)** — coach/
admin-gated + custom flag; linked from the methodology settings page.
Two panels: template metadata (framework name, client-facing description,
active toggle) and the bucket builder (HTML5 drag-to-reorder; per bucket:
name, helper description, target type fixed $/% of income/none, target
value, example-transaction chips with a 3+ recommendation, design-system
color-ramp picker, delete). Hard validation: ≥ 2 buckets, unique names
(case-insensitive), percentage buckets sum ≤ 100, coherent target values
(`validateTemplateInput` codes `duplicate_bucket_names`,
`percentage_sum_exceeded`, `target_value_invalid`, `too_few_buckets`).
Soft warnings (returned, non-blocking): buckets without examples, similar
bucket names ("Savings" vs "Save" — containment or ≥ 70% shared prefix).
"Preview as client" renders a read-only mock of the onboarding allocation
screen (sample $5,000 income) — no save. Backed by
`GET/POST /api/coach/settings/methodology/custom` (POST = atomic template +
buckets upsert in one D1 batch; audited `coach.custom_method.updated`).
Saving never cascades onto existing clients (snapshots; color excepted).

**Custom setup (`/app/onboarding/custom`)** — single client component,
5 internal steps (gated like the other flows + the custom flag for NEW entry
+ the active-coach-template gate, which redirects to the picker when unmet):
1. *Connect accounts* — same as the other methods (skipped/skippable).
2. *Income* — `POST /api/onboarding/custom/income` (monthly take-home,
   ≥ $0.01; method stamped 'custom').
3. *Introduction* — "Your coach uses [Template name]" + the coach's own
   description + "Here's how it works" bucket list (color dots, helper
   text). Data: `GET /api/onboarding/custom/template` (live coach template +
   resume state; 409 `no_coach_template` when unavailable).
4. *Bucket allocations* — per bucket: name (large), description (helper),
   coach's target framing (fixed $ shown and prefilled editable; % shown
   with the computed $ from the client's income; untargeted = optional
   input), running Income / Total assigned / Remaining footer
   (color-coded). All-targeted templates must reach exactly $0 remaining;
   any untargeted bucket allows a positive remainder (becomes the
   dashboard's "unallocated" virtual bucket); over-allocation blocked.
5. *Summary* — bucket cards in the coach's colors with the chosen targets +
   "0% used", coach badge → `POST /api/onboarding/custom/complete`
   (re-validates against the ACTIVE template, snapshots it into
   `custom_method_client_setup`, replaces `custom_method_bucket_targets`,
   stamps method_data {template_id, bucket_count} + completed_at,
   first-completion coach email) → `/app`.

**Custom dashboard** — `/app` renders `CustomDashboard` (self-fetch
`GET /api/custom/summary`) for completed custom users. Layout adapts to the
coach's bucket count: 2–3 side-by-side cards, 4–6 grid, 7+ compact list.
Per bucket card: name in the bucket's color ramp, effective target $,
actual $ this month, progress bar, transaction count. Header shows the
template name + the unallocated amount when positive. Recent transactions
carry a colored bucket pill — changing it posts `POST /api/custom/mappings`
(manual wins over AI; archived buckets stay selectable for historical
re-labeling). The summary GET runs the lazy AI pass (`?map=0` skips).

**Coach methodology settings (`/coach/settings/methodology`)** — radio cards
+ client-choice toggle backed by `GET/POST /api/coach/settings/methodology`
(role-gated coach/admin; POST validates the default against available
methods; defaulting to custom additionally requires the coach's active
template; audited). Linked from the settings tab strip; links on to the
custom builder when the flag is enabled. Viewing or saving the settings
(page render, REST GET, or POST) marks the coach-onboarding
"confirm your methodology" step (Gap 10, specs/coach-platform.md).

**Per-client override** — the roster detail panel
(`ClientBudgetDetailPanel`) shows a "Budget method" row with an Edit form;
changing methods on a setup-complete client surfaces the redo warning and an
opt-in reset checkbox → `POST .../budget-method` (gate: real active
connection, admin bypass refused; assigning custom requires the coach's
active template).

**Per-client custom template override** — for custom-method clients the
detail panel adds a "Customize template for this client" editor prefilled
from the client's SNAPSHOT (full bucket shape rides on the `custom`
sub-object of `GET .../budget-setup`). The coach can rename buckets, change
targets/descriptions/examples/colors, and add or remove buckets for this
client only → `POST .../custom-template-override` (full template+buckets
body, same validation as the global endpoint). On save: snapshot rewritten,
changed-target personal rows cleared, 30-day recategorization kicked off
(status copy "recategorizing their recent transactions…"), client emailed.

**Coach invites** — `createCoachInvitation` snapshots coach_settings into
the invitation; `redeemInvitation` stamps `coach_connections.budget_method`
from the snapshot when `allow_client_choice` was 0 (when 1, no override —
the picker recommends live coach settings).

**Coach roster/detail** — `buildClientBudgetSummaries` enriches zero-based
clients (per-chunk: categories + `computeZeroBasedSpendForUsers`) with
income, category count, over-budget count, largest overrun, and top-3
groups by budget (the client-card mini-bars). The detail endpoint
(`GET .../budget-setup`) gains the `zeroBased` sub-object + `methodOverride`.
Sprint 3: 50/30/20 clients get a `fiftyThirtyTwenty` roster sub-object
(income, three target + actual percentages, `mostOffTargetBucket` = largest
|actual − target| delta) rendered as three mini rings + an off-target badge
(`FiftyThirtyTwentyMiniRings`), and a detail sub-object (per-bucket
target/actual cents + pct, unmapped count) in the accordion panel.
Sprint 4: custom clients get a `custom` roster sub-object (template name,
bucket count, buckets over/under target, `mostOffTargetBucket` = largest
|actual − target| with delta cents + pct, top-3 buckets by target $)
rendered as colored mini-chips + an off-target badge (`CustomMiniCards`),
and a detail sub-object (full snapshot buckets with effective target +
actual, unmapped count) feeding both the read view and the override editor.

**Method-aware session prep (Sprint 3)** — the slide-over's
`POST .../session-prep` delegates to `generateSessionPrep`
(`lib/ai/summaries/`), which routes to the resolved method's prompt template
(Plan Ahead: bucket framing; zero-based: category-$ framing; 50/30/20:
percentage framing). The response carries `method` (`.optional()` on the
wire) and the slide-over shows it as a badge. KV cache 4h per
(client, month); pre-Sprint-3 cached entries parse with `method: null`.

**Customer settings card (`/app/settings/budget-method`, Sprint 5)** — added
to the settings nav. Shows the current method (BUDGET_METHOD_INFO name +
description), "Setup completed [date]" (or "Setup in progress"), and either
the "Change method" flow (self-serve: picker of the OTHER methods with the
archive warning, confirm/cancel — closing without confirming changes
nothing) or, when the coach has choice OFF, "[Coach name] manages your
budget method… bring it up in your next session" (no button). Backed by
`GET /api/budget-method` (the REST mirror of the card's data for mobile).

**Method change flow (Sprint 5)** — `POST /api/budget-method/change`
{ budgetMethod } → validates choice permission + not-same-method + custom
gate, runs `changeBudgetMethod` (archive + history + fresh row), flags +
emails the coach when connected, audits `budget_setup.method_changed`, and
returns `{ archivedSetupId, newSetupId, hasPriorSetupForNewMethod,
redirectTo }`. redirectTo = the restore-offer interstitial when a completed
prior setup exists for the new method, else the method's onboarding flow.
Mid-change the dashboard renders the "Setup in progress" card ("You're
setting up [method]" + Continue setup → the method's flow, which resumes
from its saved state) instead of a blank method section.

**Restore offer (`/app/onboarding/[method]/restore-offer`, Sprint 5)** — a
full interstitial (dynamic segment over the onboarding-path slugs), shown
only mid-change with a restorable predecessor (else it redirects on).
"Welcome back to [method]" + a method-specific summary of the archived
setup (Plan Ahead: fixed/day-to-day totals + sinking-fund count; zero-based:
category count + income; 50/30/20: pct split + income; custom: snapshot
template name + bucket count, with a warning when the coach's template has
since been deleted/deactivated) + last-used date. "Restore my previous
setup" → `POST /api/budget-method/restore` { archivedSetupId } → un-archive
+ abandon the attempt + gap-review stamp + audit `budget_setup.restored` →
dashboard. "Start fresh" → the onboarding flow. A custom restore can come
back 409 `stale_buckets` (Gap 11): the actions component shows the coach-
removed bucket names in an amber warning and swaps the primary button to
"Restore anyway", which re-POSTs with `{ force: true }`.

The interstitial's data has a REST mirror for mobile (Gap 3, 2026-06-11):
`GET /api/budget-method/restorable` → `BudgetMethodRestorableResponse`
`{ method, restorable: { archivedSetupId, archivedAt, summaryLine,
templateWarning } | null }` — the active (incomplete) setup's method plus
its restorable predecessor; `restorable` is null when no offer applies
(no active setup, setup already complete, or nothing restorable). The
one-line recap is built by the shared
`lib/budget-methods/restore-summary.ts` `summarizeRestorableSetup` (used by
the web page AND the route, so the two surfaces can't drift).

**Existing-user migration (`/app/welcome-back`)** — the dashboard guard sends
a consumer with no active setup row here on their first method-less `/app`
load (later loads go to the method picker). The page stamps
`setup_prompted_at` on first render (audited `budget_setup.migration_prompted`),
re-validates state (complete → `/app`; own row in progress → resume its flow;
coach-locked method → straight into that flow, no picker), and otherwise
renders the standard method cards with returning-user copy ("Welcome back —
one quick step" + the "your accounts are already set up" reassurance
footnote). Selection posts `POST /api/budget-method/initialize` → creates the
incomplete setup row, audits + fires the
`budget_method_migration_initialized` analytics event, returns
`{ setupId, redirectTo }` → the method's own onboarding flow, whose
connect-accounts step already self-skips when a non-disconnected Plaid item
exists (a revoked item naturally re-surfaces the step as a skippable
reconnect prompt). Completion stamps `setup_completed_migration = 1` and
fires `budget_method_migration_completed` (plus the richer
`migration.completed` Gap-4 event with account age).

**Method-aware analytics (Gap 4)** — every funnel/engagement surface in this
spec emits a Zod-validated event through `trackEvent()`
(`lib/analytics/events.ts`): the onboarding funnel
(`onboarding.method_picker_viewed` → `method_selected` → per-method
`step_completed` → `completed` via `trackBudgetSetupCompleted` in
`lib/budget-methods/setup-analytics.ts`), method change/restore
(`method.changed` / `restore_offered` / `restored`; declines are derived, not
emitted), coach overrides (`coach.client_method_changed`), session prep +
nudges, method-specific creation events (sinking funds, zero-based
categories, 50/30/20 preset, custom templates/overrides), AI summary events,
`dashboard.viewed` (web RSC + mobile mirror, with `is_partner`), and the
daily-cron time-derived events (`onboarding.abandoned`,
`household.invite_expired`, `migration.abandoned` —
`src/workers/cron/budget-method-events.ts`). MUST NOT put free-text user
content in payloads — preset names are allowlisted via
`lib/budget-methods/defaults.ts`, everything else becomes `"custom"`. Full
event→seam map: `docs/product-analytics.md`; dashboard SQL:
`lib/analytics/queries.ts`.

**Coach review banner (Sprint 5)** — roster cards (mobile card + desktop
Setup cell) show "[Client] changed methods on [date] — review recommended"
while `method_changed_reviewed = 0`; Dismiss posts
`POST /api/coach/clients/[clientId]/acknowledge-method-change` (real
connection only, admin bypass refused) and refreshes. The roster wire
carries it as `coachClient.methodChangedAt` (`.optional()`, null once
reviewed).

## Pay Yourself First (Sprint 6)

One sentence: move your savings first, spend the rest however you like.

**Invariants:**

- **PYF has NO transaction categories.** Transactions flow into a plain feed —
  never assign bucket/category metadata to a PYF user's transactions; the
  Vectorize mapping resolver returns `bucketOrCategory: null` for every PYF
  transaction (explicit case in `lib/budget-methods/mapping.ts`). The
  simplicity is intentional.
- **Available-to-spend is always `monthly_income_cents −
  savings_target_cents`.** Nothing else is ever subtracted — no bills, no
  fixed expenses; that would change the method's character.
- **PYF month spend is BUDGET-JUDGMENT spend, month-bounded on both ends
  (2026-07-21).** Every "available-to-spend − spent" surface subtracts the
  same figure: `budgetSpendExclusionClause` (transfers/rewards excluded AND
  one-off `excluded_from_rate = 1` rows dropped), `monthStart ≤ date ≤
  monthEnd`. Four surfaces share the basis — the PYF dashboard/summary route
  (`computePayYourselfFirstActivityForUsers`), the pace alert
  (threshold-alerts PYF branch), the safe-to-spend helper's PYF override
  (`computeSafeToSpend` → daily push + mobile hero, which runs its own
  judgment SUM and returns it as `pyfSpentCents` for breakdown displays),
  and the web hero's inline PYF branch. Never subtract the transfer-only
  cash-flow total (that's the stat strip's Spent cell) — a one-off row made
  the push/hero disagree with the budget page at the same instant — and
  never drop the `date <= monthEnd` bound (a future-dated manual row counted
  against the current month on the page only). Guard:
  `__tests__/lib/budget/safe-to-spend-pyf.test.ts`.
- **Derived values are recomputed on every save, never trusted stale.**
  `method_data` carries `savings_target_type` ('fixed_amount' | 'percentage'),
  `savings_target_value` (cents or integer % 1–95), and the derived
  `savings_target_cents` + `available_to_spend_cents` (stored for fast roster
  reads). The savings-target route recomputes both; an income re-save
  recomputes them against the new income. A percentage target is floored at
  $1 (`payYourselfFirstTargetCents`); a fixed target ≥ income is rejected
  (400 `target_exceeds_income`); a target against null income is rejected
  (409 `income_missing` — the client redirects back to the income screen).
- **Savings-target basis: `take_home` (default) or `gross` (2026-08-20).**
  `method_data.savings_target_basis` decides which income a PERCENTAGE target is
  a share of. On `take_home` (every pre-2026-08-20 setup) pre-tax 401(k)/HSA is
  excluded from the target AND its progress — that money isn't in take-home, so
  counting it is a basis mismatch that also silently raises the spending
  allowance. On `gross` the percentage applies to declared gross pay, the
  employee's own deferrals count toward attainment (prorated onto the
  month-to-date window, matching how progress is measured), and
  available-to-spend subtracts only the remainder that must leave checking:
  `take_home − max(0, target − pretaxOwn)`.
  - **Employer match is excluded from both sides** — the ratio measures the
    user's own saving against their own pay, and declared gross pay doesn't
    include the match either. (The Real Savings Rate card deliberately differs:
    it counts the match against a "gross pay + match" denominator.)
  - `gross` with no declared gross falls back to take-home and reports
    `grossMissing`; the write path returns 409 `gross_income_missing`. A target
    of "25% of nothing" must never resolve to $0 and hand over the whole income.
  - A `fixed_amount` target is basis-free and always stores `take_home`.
  - **Only PYF may use `gross`.** Spending-partition methods (50/30/20,
    zero-based, envelope, plan-ahead) MUST stay on take-home: 50/30/20's
    percentages sum to exactly 100 of one income figure, and on gross the
    needs+wants share alone can exceed take-home; zero-based and envelope can't
    allocate money that never arrives. They credit pre-tax to savings PROGRESS
    reporting instead. Helpers: [lib/budget-methods/savings-basis.ts](../lib/budget-methods/savings-basis.ts).
- **Savings-transfer detection is best-effort and its copy never accuses.**
  Detector (`detectSavingsTransferForUsers`): the TOTAL moved toward savings
  across the WHOLE month vs the target ±5%. **Four states:** `detected` /
  `partial` / `not_detected` ("not recorded yet" — never "not done") /
  `untrackable` (nothing observable → "status unknown — connect a savings
  account to track this"). `savedCents` is present in EVERY state so surfaces
  render "$1,083 of $1,531" rather than a bare boolean. Never present a
  non-detected transfer as confirmed missing; the client may save to an
  unconnected account. The AI generators carry the same framing, and `partial`
  is FACTS-ONLY (state the figures; never "behind" or "short" — the month may
  still be in progress).
  - **What counts (2026-08-18 rewrite).** Two paths: **(A)** inflows into a
    wealth account (`isWealthAccount`, [lib/savings/earmarked.ts](../lib/savings/earmarked.ts))
    — destination-based and CATEGORY-FREE, which matters because PYF assigns no
    categories; catches paycheck direct-deposit splits. **(B)** outflows from
    checking carrying a saving/investing `flow_role`, whose destination is NOT
    a connected account — catches contributions to an unconnected brokerage,
    which have no inflow leg to observe. Withdrawals OUT of a wealth account
    are never counted (same direction rule as the savings rate).
  - **Dedup uses CONFIRMED `transfer_pairs`, never an amount+date heuristic.**
    A fuzzy "same amount within ±3 days" match collapses two genuinely
    different transfers that look alike — e.g. a $250 payroll split into
    savings on the 12th and a $250 brokerage contribution on the 14th, which is
    a real biweekly pattern and would have been halved. Pairing coverage is
    complete here because this detector only ever runs on the CURRENT month (or
    the previous one for an early-month score) and pairing has been live since
    2026-05-26 — unlike the 6-month savings-rate window, there are no unpaired
    legacy rows to fall back for.
  - **Pre-tax 401k/HSA is deliberately EXCLUDED.** The target is a % of
    take-home; adding pre-tax to the numerator against a take-home denominator
    inflates the ratio — the basis mismatch `savingsRateBasis` exists to
    prevent. To count pre-tax, move the target BASIS to gross; do not widen the
    numerator. Pre-tax already blends correctly into the savings RATE.
  - **The pre-2026-08-18 detector matched ONE checking outflow against the FULL
    target inside the first 5 days.** That shape assumes a monthly lump sum and
    silently reported `not_detected` for biweekly savers, split savers, and
    direct-deposit savers alike. Do not reintroduce a single-transaction or
    first-N-days match. Guard:
    `__tests__/lib/budget-methods/pyf-transfer-detection.test.ts`.
  - **Household merge SUMS members, then compares to the shared target ONCE**
    (`householdSavingsTransfer`, and the same logic inline in the summary
    route). Merging per-member statuses would report two `partial`s for a
    couple who each moved half the target.
- **Flag-for-coach-review is PYF's one per-transaction action.**
  `pyf_flagged_transactions` (compound-core, migration 0093; unique
  user_id+transaction_id; same cross-DB shape as the 50/30/20 mappings).
  Client flags/unflags via `POST /api/pay-yourself-first/flag` (ownership
  checked against the budget owner's ledger; partner flags persist under the
  OWNER's user_id, Gap-2 style). The coach's "Mark reviewed"
  (`POST /api/coach/clients/[clientId]/pyf-flag-review`, real connection
  only, audited `pyf.flag_reviewed`) stamps `reviewed_at`/`reviewed_by` —
  rows are kept, never deleted. Open flags are the coach's agenda items
  (detail panel + session prep) and drive the `needs_attention` status.
- **Status ladder:** `over_budget` when month spend > available × 1.05;
  `needs_attention` when any open flag exists (before the shared
  staleness checks); otherwise the shared ladder applies.
- **PYF is the on-ramp method.** The dashboard shows a dismissible upgrade
  prompt once the completed setup is 60+ days old (KV
  `pyf_upgrade_prompt_dismissed:<userId>`, no TTL — dismiss is forever;
  coach-connected users get "Ask my coach", others "Explore other methods").
  The coach detail panel + session prep carry the graduation cue when the
  client is 60+ days on PYF with the transfer detected 2 months running.
  `pyf.method_upgraded` fires in `POST /api/budget-method/change` when
  `from_method === 'pay_yourself_first'` (months_on_pyf from the archived
  row's created_at) — the key signal for the on-ramp thesis; don't remove
  either without discussion.
- **Picker order is complexity low → high** (`METHOD_PICKER_ORDER`: PYF,
  50/30/20, Plan Ahead, zero-based, custom) on both the web picker page and
  `GET /api/onboarding/method` (mobile renders payload order).
  `BUDGET_METHODS` itself stays append-only — analytics enums and DB checks
  key off it.

**Flow** (`/app/onboarding/pay-yourself-first`, mobile
`/onboarding/pay-yourself-first`): connect accounts (shared, skippable) →
income (`POST /api/onboarding/pay-yourself-first/income`) → savings target
(segmented fixed-$/percentage control; 10/15/20%-of-income suggestion chips;
5–50% slider; live "Available to spend" readout — the whole method in one
number; `POST .../savings-target`, GET same route for resume) → summary
(income / save-first / available; sub-10% targets get a gentle non-blocking
nudge; `POST .../complete` requires income + target — codes `income_missing`
/ `target_missing` — and fires the standard first-completion coach email).

**Dashboard** (`GET /api/pay-yourself-first/summary`): available-to-spend
hero with a green (<80%) / amber (80–100%) / coral (over) progress bar,
savings-status card (target + transfer state), the plain feed with the flag
toggle, and the upgrade prompt. The route also emits the month-deduped
(KV-marker) `pyf.savings_transfer_detected` / `pyf.over_available` events.
Coach roster carries `budget_summary.payYourselfFirst` (income, target $ and
computed %, available, spent, transfer detected, open-flag count); the client
card renders the savings chip + spent-of-available bar + flag badge.

## Envelope (Sprint 7 — built 2026-06-12)

One sentence: fund named envelopes each month, spend them down, and whatever
is left (or overdrawn) carries into next month.

Envelope is mechanically "zero-based plus carry": assign dollars to buckets,
but the unspent balance rolls forward instead of resetting. The carry is the
method's identity — without it this would just be a zero-based skin.

**Method id:** `'envelope'` — appended to `BUDGET_METHODS` (append-only;
analytics enums and DB checks key off it). Picker order slots it between
Plan Ahead and zero-based (complexity low → high).

### Invariants

- **Negative carry rolls forward — strict envelope semantics.** An overspent
  envelope starts the next month in the hole (`carry_in_cents` may be
  negative; UI shows a red "−$X carried in" chip). There is NO forgiving
  floor-at-zero mode — softening the carry silently destroys the method's
  disciplinary signal. (Decided 2026-06-12.)
- **`carry_out` is never stored.** It is always derived:
  `carry_out(m) = funded_cents + carry_in_cents − netSpend(m)`, where
  `netSpend` sums the transactions EXPLICITLY mapped to the envelope, refunds
  netted. **Explicit mapping wins (2026-06-16):** a mapped transaction counts
  regardless of category `kind` or the one-off flag — the transfer/one-off
  exclusion governs only which UNmapped rows auto-surface for assignment, not
  what an envelope the user already assigned is allowed to hold (so
  saving/investing envelopes work). Storing only `carry_in` makes the
  snapshot impossible to drift from live spend. Any surface that shows an
  envelope balance (dashboard, coach roster, AI prompts) MUST derive it this
  way — never persist a computed balance.
- **The roll is lazy, page-first — there is NO cron.** Same pattern as the
  `budgets.rollover_cents` backfill (see lib/budget/threshold-alerts.ts
  header): the envelope summary read calls `ensureEnvelopeMonth(userId,
  monthStart)`, which inserts the current month's `envelope_ledger` rows on
  first access, computing each `carry_in` from the prior month's derived
  `carry_out`. Skipped months self-heal by walking back recursively until an
  existing row (or the envelope's creation month) is found, bounded at 12
  months — older gaps read as `carry_in = 0`. Documented trade (identical to
  the existing budget-rollover trade): a read before the user's first
  open of the new month sees `carry_in = 0` and is marginally eager.
- **`carry_in` is a snapshot taken at roll time and is never recomputed.** A
  back-dated edit/refund landing in an already-rolled month changes that
  month's *derived* `carry_out` but does NOT ripple into downstream
  `carry_in` snapshots — surfaced, never auto-healed (same stance as Gap-11
  snapshot divergence). The small drift is visible only when auditing a
  closed month.
- **`funded_cents` is snapshotted per month.** Editing
  `envelope_buckets.monthly_funding_cents` affects FUTURE months only; past
  `envelope_ledger.funded_cents` values are frozen (same principle as the
  custom `template_snapshot`).
- **Envelopes are soft-deleted, never hard-deleted, once mapped or rolled**
  (`deleted_at`, Gap-13 style). `ensureEnvelopeMonth` skips archived
  envelopes when creating new month rows; historical `envelope_ledger` rows
  and transaction mappings stay valid ("Archived envelope" label). Every
  active-envelope read filters `deleted_at IS NULL`.
- **`method_data` carries only recomputed rollups** — `envelope_count`,
  `funded_total_cents`, `unfunded_income_cents` (= income − Σ funding) —
  recomputed on every save (PYF rule); never trust a stale derived value.
- **Status ladder:** `over_budget` when any active envelope's
  `netSpend(m) > (funded_cents + carry_in_cents) × 1.05` (carry-inclusive —
  a carried surplus legitimately absorbs an over-funding month); otherwise
  the shared staleness ladder applies.
- **Partner view follows Gap 2 exactly:** the lazy roll + envelope structure
  (buckets, funding, carry ledger) are the budget OWNER's; envelope-defining
  writes (create/edit/archive, funding changes) are owner-only
  (`requireBudgetOwner`, 403 `owner_only`). **Spend is HOUSEHOLD-scoped**
  (2026-06-28, see the Gap 2 §Method SPEND invariant): both spouses' spend
  sums into the owner's envelopes; a mapping row is stamped under the
  TRANSACTION owner's user_id (not the owner's) so the per-member spend read
  finds it. The bucket→goal/debt auto-apply stays owner-scoped.
- **Method change/restore never touches envelope data:** `envelope_buckets` +
  `envelope_ledger` join the raw-data-tables list in
  `lib/budget-methods/method-change.ts` — a switch away and back restores
  every carry intact.
- **AI mapping follows the shared rules:** confidence threshold 0.7,
  `source='ai'` at/above, manual always wins; Vectorize `bucketOrCategory` =
  envelope name; prompts live in `lib/budget-methods/envelope/prompts.ts`
  (one versioned template, never a mega-prompt); the four AI summary
  generators live in `lib/ai/summaries/envelope/` and register in
  `router.ts`.

### Data model (compound-core, migration 0095)

Migration 0095 also REBUILDS `budget_setup`, `coach_settings`, and
`coach_profiles` to widen their `budget_method`-family CHECK constraints to
the full six-method list — fixing the latent Sprint-6 gap where
`'pay_yourself_first'` was never added to any CHECK (a PYF setup INSERT
violated the constraint at the DB level). Adding a future method to
`BUDGET_METHODS` requires repeating that rebuild (SQLite can't alter a CHECK
in place).

```sql
-- Definition (changes rarely)
CREATE TABLE envelope_buckets (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  name                  TEXT NOT NULL,
  color                 TEXT,
  monthly_funding_cents INTEGER NOT NULL DEFAULT 0,
  sort_order            INTEGER NOT NULL DEFAULT 0,  -- insertion order only; lists render A-Z (dbListEnvelopes ORDER BY name)
  deleted_at            TEXT,            -- soft delete only
  created_at / updated_at
);

-- One row per envelope per month — the carry snapshot
CREATE TABLE envelope_ledger (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  envelope_id    TEXT NOT NULL,
  month          TEXT NOT NULL,           -- YYYY-MM-01
  funded_cents   INTEGER NOT NULL,        -- funding snapshot at roll time
  carry_in_cents INTEGER NOT NULL,        -- prior month's derived carry_out; MAY BE NEGATIVE
  created_at,
  UNIQUE(user_id, envelope_id, month)
);
```

Transaction → envelope mappings reuse the shared mapping-table shape
(user_id + transaction_id unique, `source` 'manual'|'ai'|'rule', cross-DB
like the zero-based/50-30-20 mappings; the column has no CHECK — the value
set is app-enforced).

### Roll algorithm (`ensureEnvelopeMonth` in lib/budget-methods/envelope/setup.ts)

The pure carry-chain math lives in `chainCarries` (unit-tested:
`__tests__/lib/budget-methods/envelope-roll.test.ts` — negative carry,
refund netting, multi-month back-walk, funding-snapshot freezing,
mid-stream envelope creation). `ensureEnvelopeMonth(db, env, userId,
monthStart)` finds the most recent materialized month within the
12-month bound (`ROLL_WALKBACK_MONTHS`), computes net spend per
(month, envelope) over the gap from mapped transactions (explicit mapping
wins — all mapped rows count, refunds netted), chains
`carry_in(m+1) = funded(m) + carry_in(m) −
netSpend(m)`, and INSERT OR IGNOREs every generated row (idempotent —
concurrent first-reads from web + mobile racing on the 1st settle on one
row). It returns `{ rows, rolled }`; `rolled: true` (actual materialization)
is the only trigger for the `envelope.month_rolled` event so it can never
fire once per page view. No anchor within the bound → carry_in = 0.
Intermediate skipped months materialize with the envelope's CURRENT funding
as their snapshot (the historical value was never materialized — documented
best-available).

### Flow

Onboarding at `/app/onboarding/envelope` (web `EnvelopeFlow.tsx`, mobile
`/onboarding/envelope`): connect accounts (shared, skippable) → income
(`POST /api/onboarding/envelope/income`) → envelopes (preset suggestions
from `ENVELOPE_DEFAULT_ENVELOPES` in `lib/budget-methods/defaults.ts` with
design-system color ramps, custom add, ADVISORY "left unfunded" readout —
envelopes deliberately do NOT need to sum to income; `GET/POST
/api/onboarding/envelope/envelopes`, GET for resume; POST clean-replaces
buckets + ledger + mappings and is rejected 409 `already_complete` on a
completed setup — post-setup edits must go through soft-delete) → summary
(explains the carry mechanic) → `POST /api/onboarding/envelope/complete`
(codes `income_missing` / `envelopes_missing`; standard first-completion
coach email + migration stamp).

### Dashboard

`GET /api/envelope/summary` (the lazy roll + lazy AI-mapping trigger;
`?map=0` skips the AI pass after a manual assign) feeds
`components/dashboard/envelope/EnvelopeDashboard.tsx` (web, rendered on
/app and /app/budget) and `mobile/components/method-dashboard/
EnvelopeSection.tsx`: month rollup (total remaining / available / funded +
carry), per-envelope spend-down bars against `available = funded +
carry_in` with the carry chip (green surplus / red deficit), and the
"Needs an envelope" queue → `POST /api/envelope/mappings`
(`envelope_not_found` for archived/foreign envelopes; manual wins). A mapped
transaction can be removed from its envelope entirely (back to the unmapped
review queue) via `DELETE /api/envelope/mappings` (`{ transactionId }`;
idempotent — `{ removed: false }` when already unmapped) — it reverses any
auto-applied goal/debt link (reverse-only `handleBucketMappingChange`) but
learns/unlearns no rule. Surfaced on the transactions-list `MethodBucketChip`
("Remove from budget" option) and the mobile `MethodBucketCard` sheet;
envelope-only (the other mapping methods have no DELETE route yet — reassign
only). Wire
shapes: `envelopeSummaryResponseSchema` / `envelopeSetupStateResponseSchema`
in `schemas/api/responses.ts`. Events: `envelope.envelope_added` (names
allowlisted via `analyticsEnvelopeName`), `envelope.transaction_categorized`
(ai + confidence / manual), `envelope.month_rolled`
(negative_carry_count — the strict-carry health signal).

### Coach surfaces (2026-06-12)

The roster (`buildClientBudgetSummaries`) gives envelope clients a
`budgetSummary.envelope` sub-object (count, funded/carry/spent/remaining
totals, `envelopesOverBudget`, top-3 envelopes by funded $ → the
`EnvelopeMiniBars` card bars; mobile `ClientMethodSummary` envelope
variant), and the detail (`GET .../budget-setup`) carries the full
per-envelope `envelope` block. Both derive through
`buildEnvelopeMonthOverview` (lib/budget-methods/envelope/setup.ts) — the
SAME funded + carry_in − netSpend derivation `GET /api/envelope/summary`
uses, but via `projectEnvelopeMonth` (2026-07-10 — READ-ONLY, same carry math,
NEVER writes `envelope_ledger`) rather than `ensureEnvelopeMonth` (no AI pass
either way), so the coach can never see a different balance than the client's
dashboard. Only the client's own `/api/envelope/summary` read still lazily
MATERIALIZES the roll via `ensureEnvelopeMonth` — the roll algorithm's "lazy
roll, `carry_in` never recomputed" invariant above is unchanged, it just no
longer fires from a coach's GET. The roster passes
`envelopesOverBudget` into `computeBudgetSetupStatus`, completing the
envelope leg of the status ladder.

### Post-setup edits (2026-06-12)

Envelope joins the Budget-targets editor (web: inline edit/archive/add
affordances directly on `EnvelopeDashboard`'s rows on `/app/budget`; mobile
`settings/budget-targets/envelopes`, reached from the Budget tab):
- `POST /api/settings/budget/envelope/envelopes` adds one envelope (joins
  the carry chain at carry_in = 0 on the next lazy roll; cap 50 active,
  code `too_many_envelopes`).
- `PATCH/DELETE .../envelopes/[envelopeId]` rename/refund/archive. A
  funding change affects FUTURE months only — the current month's ledger
  snapshot stays frozen. DELETE is ALWAYS the soft delete
  (`envelope_not_found` when missing); history + mappings are kept.
- Every write recomputes the method_data rollup (`refreshEnvelopeRollup`),
  and the income PATCH does too (keeps `unfunded_income_cents` fresh).
  Codes: `method_mismatch`, `envelope_not_found`, `too_many_envelopes`,
  `owner_only`. Audited as `budget_settings.envelope_{added,updated,archived}`.

## Mapping rules (migration 0097, 2026-06-12)

Merchant→target rule learning for the four mapping-based methods (envelope,
zero_based, fifty_thirty_twenty, custom). plan_ahead already infers
deterministically from `fixed_bills`; PYF has no mappings by design — neither
participates. Implementation: `lib/budget-methods/mapping-rules.ts`; the
4-pass matcher is SHARED with the category system
(`lib/categories/match-rule.ts` `matchMerchantRule` — entity+counterparty →
entity → pattern+amount → pattern-wide with payment-network gating).

- **Learning is implicit and silent.** Every MANUAL assignment through a
  `/api/<method>/mappings` POST upserts a rule (no checkbox, unlike the
  category system's explicit `createRule`) — corrections overwrite,
  last-write-wins per (owner, method, merchant key). Best-effort by
  contract: a rule hiccup never fails the user's assignment.
- **Scope is the budget owner** (Gap 2): rules persist under
  `getBudgetOwnerId`, like the mapping rows themselves — a household
  partner's assignment teaches the shared budget's rules.
- **Merchant key mirrors `category_rules`:** entity-keyed when Plaid Enrich
  populated `merchant_entity_id` (jitter-proof), else
  `normalizeMerchant()` pattern; payment-network wires (Venmo/Zelle/Cash
  App/PayPal/Apple Cash) bind to the exact amount, ordinary merchants are
  merchant-wide. Unusable keys (`!isUsableRuleKey` and no entity) learn
  nothing.
- **Apply order: rules BEFORE AI.** Each `mapUnmapped*` entry point replays
  rules first, persisting hits via the method's `INSERT OR IGNORE` helper
  as `source='rule'` (manual/AI rows never clobbered), then sends only the
  remainder to the Workers-AI batch. Deterministic replay of an explicit
  user decision never goes through a model — and therefore also runs for
  AI-opted-out users (the opt-out gate moved to the AI remainder only).
- **Back-apply is CURRENT-MONTH only.** Learning back-applies to the
  owner's other same-merchant charges dated in the current month
  (excluding the source transaction). Historical months are never
  remapped — rewriting them would silently shift closed envelope carry
  math ("surfaced, never auto-healed"), and gap-period/review semantics
  stay manual.
- **Dead targets fall through, rules survive.** At apply time the caller
  passes its live target set (active envelopes, `deleted_at IS NULL`
  zero-based categories, the client's SNAPSHOT's active custom buckets —
  never the live template, the static 50/30/20 keys); a rule pointing at a
  dead target is a non-match (→ AI) and the rule row is never auto-deleted
  — restoring the target revives the rule.
- **Method changes don't touch rules.** Rules key on the method's own
  target ids, which a method change never deletes (Sprint 5) — they go
  dormant with the method and are live again after a restore.
- **A mapping row pointing at a soft-deleted target blocks rule repair.**
  Such transactions read as unmapped on the dashboards but still hold a
  row, so the rule's `INSERT OR IGNORE` won't touch them — they stay in
  manual review (same stance as the AI pass; a manual re-assign upserts).
- **Analytics:** rule-applied mappings fire the method's
  `*.transaction_categorized` event with `source: "rule"`, `confidence:
  null` (zero-based + envelope; 50/30/20 and custom have no per-txn event)
  — the measure of how much manual review the feature eliminates.

### Returning to a method — re-onboard stickiness (2026-06-22)

Leaving a method and later returning must keep transactions stuck to the
structure. Two return paths:

- **Restore** (Sprint 5) un-archives the prior completed setup; structure was
  never deleted, so ids — and therefore mappings, envelope carries, rules,
  links — come back intact.
- **Fresh re-onboard** (the user re-runs the onboarding screen instead of
  restoring) goes through the method's clean-replace. This path USED to
  `DELETE` the structure and re-`INSERT` it with fresh UUIDs, which dropped
  every mapping AND silently **orphaned** `method_mapping_rules` +
  `method_category_links` — their `target_id` still pointed at the deleted
  bucket/category, so the lazy mapper's "dead target → AI fallthrough" guard
  discarded 100% of the user's learned rules and re-guessed every transaction
  (gas/electric/life-insurance → Entertainment: the 2026-06-22 incident on the
  founder's own envelope budget).

**Contract:** the id-keyed clean-replaces (`dbReplaceEnvelopes`,
`dbReplaceZeroBasedCategories`) **RECONCILE by name** — an incoming
bucket/category whose name matches an existing one (case/whitespace-insensitive,
soft-deleted rows revived, live preferred over a soft-deleted duplicate) REUSES
that row's id, so mappings, carries, rules, and links stay bound. Only genuinely
dropped names are deleted (mappings/ledger cascade), and the now-dangling
rules/links are pruned in the same atomic batch via
`pruneOrphanMappingTargetsStmts` so an orphan can never silently accumulate
again. A brand-new user has no existing rows → reconcile degenerates to a plain
insert (first-time onboarding unchanged). The pure planner
`planStructureReconcile` (`lib/budget-methods/structure-reconcile.ts`) is unit-
tested for the "same name → same id" guarantee.

`fifty_thirty_twenty` and `custom` need no reconcile: 50/30/20 mapping targets
are the fixed literals `needs|wants|savings` (never regenerated), and custom
targets are template-derived snapshot bucket ids that stay stable across a
re-snapshot (template divergence is the separate Gap-11 "surfaced, not
auto-healed" path).

### Merchant auto-map overrides (migration 0105, 2026-06-18)

Some merchants ("everything stores" — Amazon, eBay, Etsy, Walmart, Target)
sell across so many categories that **no single target is ever correct for the
merchant as a whole**, so any auto-assignment — the AI guess OR a learned
blanket merchant rule — is wrong: each order must be judged on its own. These
merchants are EXCLUDED from auto-mapping and always land in the manual review
queue. Implementation: `lib/merchants/variable-spend.ts`
(`isMultiCategoryRetailer` default list) + `lib/budget-methods/merchant-automap.ts`
(the user-configurable overlay).

- **Default vs. override.** `isMultiCategoryRetailer` is the hardcoded default
  (a STRICT subset of `VARIABLE_SPEND_MERCHANTS` — single-category stores like
  Kroger/Whole Foods/Costco keep their merchant-wide rule). Users override it
  per-merchant via `merchant_automap_overrides` (owner-scoped, Gap 2): a row
  with `mode='abstain'` adds a merchant; `mode='auto'` removes a default. A
  preference equal to the default stores NO row (revert-to-default deletes any
  override). Effective set = `(defaults ∪ abstain) − auto`, resolved against the
  `normalizeMerchant` key.
- **Four enforcement points.** (1) Every `mapUnmapped*` partitions its unmapped
  list through `partitionAbstained` BEFORE rules/links/AI — abstained merchants
  are never auto-mapped. (2) `dbLearnMappingRuleAndBackApply` refuses to learn a
  rule or back-apply for an abstained merchant — a manual assign of one Amazon
  order stays assigned but teaches nothing and doesn't sweep its siblings.
  (3) The LEDGER-category learner `dbLearnCategoryRuleAndBackApply`
  ([lib/mutations/category-rule-learn.ts](../lib/mutations/category-rule-learn.ts))
  refuses a blanket `category_rule` for the hardcoded `isMultiCategoryRetailer`
  set and returns `false` so "Apply to all" can message honestly — the web
  transactions row hides the offer for those merchants, mobile says variety
  stores are skipped. (4) The web bulk-categorize Server Action
  `bulkUpdateTransactionCategory` (`app/(app)/_actions/transactions.ts`) writes
  one entity-keyed `category_rule` per distinct merchant in the selection but
  `continue`s past any whose `normalizeMerchant` label hits
  `isMultiCategoryRetailer` — the bulk row updates still stick, they just don't
  GENERALIZE (mirrors (3); 2026-07-08 — previously this bulk path wrote a
  blanket entity-keyed rule for everything-stores with no guard). (Note:
  enforcement (3)/(4) key off the hardcoded default
  list only — the per-user override table governs the budget-bucket layer, not
  ledger category_rules.)
- **Best-effort reads.** An override-load failure in the mapping hot path falls
  back to the hardcoded defaults (categorization still proceeds).
- **Surfaces.** Managed on a dedicated "Never auto-categorize" settings page
  (web `/app/settings/auto-categorize`, mobile `(app)/settings/auto-categorize`),
  shown only for the four mapping-based methods (2026-06-18 — moved off the
  bottom of the Rules page, which now links to it). API: GET/POST
  `/api/settings/merchant-automap`
  (mirror) + `setMerchantAutomapAction`/`listMerchantAutomapAction` (web).
  Response shape: `merchantAutomapResponseSchema`. Audited as
  `merchant_automap.override.set`.

## Category links (migration 0098, 2026-06-12)

Ledger-category→bucket links — the **single-dropdown unification**: the user
links a LEDGER category to a method bucket once ("Always put Dining in
Eating out"), and from then on picking that category on a transaction also
assigns the bucket. The method chip/card becomes display + per-row override
instead of a second mandatory dropdown. Same four mapping-based methods as
merchant rules; implementation: `lib/budget-methods/category-links.ts`;
table `method_category_links` (compound-core), one link per
(owner, method, ledger category), re-linking overwrites.

- **Creation is EXPLICIT, unlike merchant rules.** A category is far broader
  than a merchant, so links are never learned silently: after a manual
  bucket assign on a categorized transaction, the web chip's toast / mobile
  alert offers "Always put <category> in <bucket>" → `POST
  /api/method-links { categoryId, targetId }`. No offer when the link
  already points at the assigned bucket. `DELETE /api/method-links
  { categoryId }` removes; `GET` lists for the resolved method. The method
  is always the budget's RESOLVED method server-side — the client never
  names it (stable codes: `method_not_mapping`, `target_not_found`,
  `category_not_found`).
- **Scope is the budget owner** (Gap 2), same as mapping rows and merchant
  rules; household partners may manage links (read-plus-categorize stance).
- **Category-change hook (both write paths).** The web Server Action
  `updateTransactionCategory` and the REST mirror `PATCH
  /api/transactions/[id]` apply the link after a non-null category write
  (`applyCategoryLinkForTransaction`, best-effort — never fails the
  change). The link result REPLACES the row's existing mapping, including a
  manual one: the category pick is fresh explicit intent, and a later
  per-row chip override still wins because it is later. Bucket→goal/debt
  links (0099) are honored — the prior assignment's auto-apply is reversed
  and the new bucket's applied via `handleBucketMappingChange`. The web
  toast names the auto-assigned bucket ("Dining set — also assigned to
  Eating out").
- **Lazy-pass order: merchant rules → category links → AI.** In each
  `mapUnmapped*` pass, links match by the transaction's ledger
  `category_id` on whatever merchant rules left over, written as
  `source='rule'` via `INSERT OR IGNORE` (manual/AI rows never clobbered),
  deterministic, AI-opt-out-proof. This is how Plaid-synced transactions
  (auto-categorized by `category_rules`/AI) flow into buckets with zero
  taps.
- **Link-creation back-apply is CURRENT-MONTH, UNMAPPED-ONLY.** Existing
  manual/AI/rule assignments are never moved; historical months never
  remapped (same stance as merchant rules); the owner's ledger only — a
  partner's own transactions are picked up by the lazy pass. Bucket links
  apply-only for the rows actually written.
- **Dead targets and archived categories are non-matches, never
  auto-healed.** Apply paths validate the target against the live list
  (`listAssignableBuckets`); an archived ledger category is simply never
  picked again (pickers offer active only). The link row survives both —
  restoring the target/category revives it. `categories` hard-deletes
  cascade the link row (FK).
- **Analytics:** `method.category_link_created` (value = `back_applied`) /
  `method.category_link_removed`; link-driven mapping writes fire the
  method's `*.transaction_categorized` with `source: "rule"` where the
  event exists (zero-based + envelope).
- **Management UI.** Web: `CategoryLinksCard` on `/app/budget` (below the
  income section; all four mapping methods, partners included, and custom
  clients too — links are the client's own categorization config, not
  coach structure). Lists links "category → bucket" A-Z, re-points via the
  row's bucket select (POST overwrite), removes (DELETE), adds (active
  unlinked categories only; archived categories/dead buckets shown pinned
  "(archived)"). Mobile: Settings → Budget targets → Category links
  (`category-links.tsx`; bucket options reuse the method summary `?map=0`
  reads). Removal copy is explicit that existing transactions keep their
  assignment — a link delete never unmaps anything.

## Bucket → goal/debt links (migration 0099, 2026-06-12)

A budget OWNER links an envelope or zero-based category to a MANUAL goal or
debt ("Car payment" envelope → the car-loan debt). Every posted transaction
mapped into the linked bucket auto-applies to the target — a `debt_payments`
row decrementing `debts.balance_cents` (full / fixed / APR-principal-split
amount, the merchant-link math from `lib/transaction-links.resolveLinkAmount`)
or a `savings_goal_contributions` row incrementing
`goals.current_amount_cents`. Implementation:
`lib/budget-methods/target-links.ts`; table `method_bucket_target_links`
(compound-core, one ACTIVE link per (owner, method, bucket), replace
deactivates the prior row). Envelope + zero-based only — custom is deferred
(per-client snapshots), 50/30/20's three buckets are too coarse, plan_ahead
is covered by merchant `transaction_links`, PYF has no mappings by contract.

- **Apply fires on mapping writes, reverse fires on remap-away.** The ONLY
  entry points are `handleBucketMappingChange` (manual mappings POST routes —
  which read the PRIOR mapping before the upsert — and the category-link
  transaction hook), `handleBucketRemap` (the BATCH form for a zero-based
  bucket delete-with-remap — every moved transaction shares the same
  `priorBucketId → newBucketId`, so it's a distinct entry point from the
  single-transaction `handleBucketMappingChange`, not a caller of it), and
  `applyBucketLinksForNewMappings` (the lazy rule/link/AI pass + manual-assign
  back-apply: previously-unmapped txns, apply-only). Reverse-then-apply
  covers linked→linked, linked→unlinked, and unlinked→linked transitions.
  - **`handleBucketRemap` skip rule (2026-07-01, perf fix).** Per-transaction
    semantics are IDENTICAL to calling `handleBucketMappingChange` in a loop
    (reverse whatever a prior mapping applied, by ledger row, so it works even
    after the link was edited/deactivated; then apply the new bucket's active
    link). But it probes ONCE up front — the new bucket's active link AND
    whether the owner has ANY `applied_via='bucket_link'` row at all — instead
    of once per transaction. When NEITHER holds (no active link on the new
    bucket AND no prior bucket-link applies exist for the owner), it's a
    constant-time no-op: nothing to reverse, nothing to apply. Before this fix,
    deleting a zero-based category with a month of mapped spend issued several
    hundred sequential D1 round-trips even for owners who never linked a
    bucket, because the prior code always ran the per-transaction loop
    regardless of whether links existed.
  - **Batched apply engine (2026-07-10 perf fix).** `handleBucketRemap`,
    `applyBucketLinksForNewMappings`, and `backApplyBucketLinkOnCreate`
    (below) now share one internal `applyBucketLinksBatch` — a batched
    ledger-txn pre-fetch, a batched reversal lookup, a batched target
    (debt/goal) pre-fetch, an in-memory simulation that threads each target's
    running balance through (so two transactions landing on the SAME debt in
    one batch see each other's effect in processing order), and one
    `db.batch()` write pass — replacing what was up to ~3-4 sequential D1
    round trips PER transaction (a 100-mapping AI/rule batch previously issued
    ~400 sequential calls). Outcomes are identical to the old per-transaction
    reverse-then-apply loop in the overwhelmingly common case; the only case
    that can shift is a batch with multiple transactions landing on the SAME
    `principal`-mode debt, where the batch's TOTAL principal/interest split is
    unchanged but per-transaction attribution could differ by a few cents from
    strict interleaving. Best-effort like every apply seam — never throws.
- **Link creation back-applies the current month** (2026-06-12 —
  `backApplyBucketLinkOnCreate`, called by the POST route after the upsert):
  posted outflow transactions ALREADY mapped into the bucket this month are
  applied immediately, so linking an envelope with spending in it visibly
  moves the target right away instead of waiting for the next mapping write.
  Same current-month-only window as merchant-rule / category-link back-apply;
  historical months are never touched. Per-transaction reverse-then-apply, so
  REPLACING a link moves this month's applies from the old target to the new
  one (prior months keep their applies — the DELETE stance). Best-effort like
  every apply seam; the outcome rides back on the save response as optional
  `backAppliedCount`/`backAppliedCents`, and both clients' success toasts
  show the applied dollar amount when nonzero (mobile also invalidates the
  goals/debts queries — balances may have just changed).
- **Posted, positive-amount (outflow) transactions only.** Refunds are
  skipped (v1 — the envelope nets them, the target doesn't). A transaction
  mapped while PENDING is skipped at mapping time and retro-applied by the
  **post-sync pass** (`applyBucketLinksAfterSync`, called from
  `lib/plaid/sync.ts` after the transaction batch): both pending→posted
  paths keep the ledger row id (in-place promotion / `ON CONFLICT` upsert),
  so the pass resolves the batch's promoted row ids + posted plaid ids,
  finds the ones already mapped under the budget owner, and applies —
  apply-only (a pending txn was never applied, so no reversal can be owed),
  idempotent on the source-key UNIQUE, gated on the owner having any active
  link (the common no-links sync adds one D1 read), best-effort like every
  other apply seam.
- **Idempotency + the merchant-link collision.** Ledger rows are keyed on
  the txn's stable `plaid_transaction_id` (ledger `transactions.id` for
  manual rows) under the SHARED unique indexes from migration 0057, with
  `INSERT OR IGNORE` — a row already applied by a merchant link is never
  double-applied. New ledger rows are stamped `applied_via='bucket_link'`;
  **reversal deletes ONLY those rows** — a merchant-link or manual row is
  never reversed by a bucket remap.
- **Reversal does not consult the link table.** It reverses whatever this
  feature applied (delete row; debt balance += amount, goal progress floored
  at 0), so it still works after the link was edited/deactivated or the
  bucket archived. A reversed target that was deleted is a no-op (the ledger
  row cascaded away with it).
- **Account-linked targets are never linkable** (derived balance —
  double-count guard, same rule as `transaction_links`): excluded from the
  pickers, rejected with 422 `target_not_linkable`. When the exclusion
  leaves the picker with nothing to offer, both clients render an explicit
  empty state instead of an empty list — distinct copy for "everything you
  have is account-linked (updates on its own)" vs "no goals/debts exist
  yet", so a populated /api/goals + /api/debts response with zero linkable
  targets never looks like a broken dropdown. A target deleted AFTER
  linking deactivates the link lazily at apply time — the mapping write
  never fails; apply/reverse are best-effort try/catch by contract.
- **Definition is owner-only** (`requireBudgetOwner`, 403 `owner_only`) via
  POST/DELETE `/api/settings/budget/method-links` (other stable codes:
  `method_mismatch`, `bucket_not_found`, `link_not_found`); partners may
  still categorize, and a partner's mapping write DOES trigger apply/reverse
  under the owner's user_id (read-plus-categorize stance).
- **Archiving a linked bucket deactivates its link** (settings DELETE
  routes); applied ledger rows stay, and restores do NOT reactivate. The
  zero-based delete-with-remap runs the full reverse-then-apply per moved
  transaction; the orphan path keeps the applies (the spend happened under
  the link).
- **Wire surface:** per-bucket `linkedTarget {kind,id,name,applyMode}`
  (`.optional()`) on the envelope/zero-based summaries + the envelope
  targets-state block; a link whose target is gone renders as no link. UI:
  picker in the inline edit panels (web dashboards / mobile
  `BucketLinkSheet`), "→ <target>" chip on linked rows.
- **Analytics:** `bucket_link.created`/`removed` (CRUD route, audited) and
  `bucket_link.applied`/`reversed` (`amount_cents` as the AE value); no
  bucket/target names in events — PII.

## Edge cases

- Sprint 1 cases unchanged (no Plaid → screen renders; repeat completion
  idempotent + no second email; etc.).
- Coach default changed mid-onboarding → existing budget_setup rows win
  (resolution step 2); only new clients get the new default.
- Coach disconnects → the removed connection's override is ignored; the
  client's own `budget_setup.budget_method` governs.
- Flag disabled mid-session → option lists hide zero-based; existing
  zero-based clients (and mid-setup users, via resolution) still function.
- Method change without forceReset → connection override only; existing
  setup keeps rendering until the client redoes setup.
- New category mid-month → remaining recomputes from current categories;
  past transactions are NOT retroactively recategorized (mappings persist
  by transaction id).
- Borderline AI confidence (e.g. 0.71) → mapped but `source='ai'`, visible
  as model-assigned.
- Assigned ≠ income → inline UI error + server 400 `income_mismatch`; the
  client cannot submit or complete.
- AI budget exhausted / model failure → transactions stay unmapped (manual
  picker still works); the dashboard never blocks on AI.
- Slider rounding (50.0 + 30.0 + 20.0 ≠ 100 float drift) → impossible by
  construction: percentages are integers and `redistributePercentages`
  normalizes the sum to exactly 100 on every move; the server re-checks.
- PYF: income not set when the savings-target screen loads/saves → 409
  `income_missing`; the client redirects back to the income screen.
- PYF: fixed target ≥ income → inline validation + server 400
  `target_exceeds_income`.
- PYF: percentage target that rounds below $1 → floored at $1 server-side
  (and in the client preview).
- PYF: no savings account connected → transfer detection returns
  `untrackable` ("status unknown" copy, never "not recorded").
- PYF: multiple savings accounts → detection scans ALL checking outflows,
  not transfers to one destination.
- PYF: over available-to-spend → coral bar + over-budget badge only; nothing
  is blocked.
- PYF: coach marks a flag reviewed → row stamped (kept), audited; client
  re-flagging the same transaction re-opens the same row.
- PYF: upgrade prompt dismissed → never shown again (KV flag, no TTL);
  no-coach users get the method-picker CTA instead of coach messaging.
- Custom percentages that don't sum to 100 → continue disabled client-side +
  server 400 `percentages_invalid`.
- Income changes after 50/30/20 setup → dollar targets recompute on the fly
  (derived, never stored).
- 50/30/20 transaction with a bucket but no category → counts toward the
  bucket's actual; just not sub-labeled in the UI.
- Method-specific AI generator missing (none today — all four methods are
  registered as of Sprint 4) → `MethodNotImplementedError` from the
  summaries router; session prep surfaces the generic "Unable to generate"
  503 `ai_unavailable`; anomaly / re-engagement / spending summary fall back
  to the method-neutral generators (they must always deliver copy).
- Coach edits template after clients completed setup → existing clients keep
  their `template_snapshot`; only NEW setups see the change (color excepted).
- Coach deletes a bucket with mapped transactions → soft-archived only;
  historical mappings stay resolvable; UI shows "Archived bucket".
- Template marked inactive mid-use → existing clients unaffected; new
  signups blocked (`no_coach_template`); the builder warns the coach.
- Bucket with 0 example transactions → AI maps on name + description only
  with the threshold raised to 0.8.
- Two similar bucket names ("Savings" / "Save") → builder warning at save
  time (non-blocking).
- Client edits a coach target during onboarding → respected; stored in
  `custom_method_bucket_targets`, never written back to the template.
- AI confidence 0.69 (just under threshold) → left unmapped, logged as
  `near_threshold_discard` for threshold tuning.
- Per-client override applied → last 30 days of NON-manual mappings re-run
  as `source='override-recat'`; manual assignments and older history are
  never touched.
- Coach changes a bucket's color ramp → cascades live to every client still
  carrying that bucket id (the one snapshot exception — purely visual).
- AI summary borrowing another method's vocabulary → every method prompt
  carries explicit negative examples ("Do NOT use … envelope categories /
  buckets / percentage targets").
- Sprint 5: rapid A → B → A → two history rows + two archived setups; the
  restore offer targets the MOST RECENTLY archived matching (completed) row.
- Sprint 5: change mid-onboarding (never completed) → the incomplete setup
  is archived like any other ('method_change') but never produces a restore
  offer; brand-new users with no setup row get the fresh row only (history
  records from_method NULL).
- Sprint 5: coach disconnects after a client change → the email already
  went out; `method_changed_at` stays set on the connection row for a
  reconnect.
- Sprint 5: `allow_client_choice` flips OFF after a completed change → the
  change stands; only new attempts are rejected (`coach_controls_method`).
- Gap 14 (2026-06-12): `POST /api/budget-method/change` is rate-limited to
  5 changes/hour per user (429 + `Retry-After`, standard `rate_limited`
  shape) — each change archives a setup, appends history, and may email the
  coach, so churn is capped.
- Sprint 5: restore attempted on a 'coach_reset' archive → 403
  `not_restorable`.
- Sprint 5: restore-offer for a custom setup whose coach template was since
  deleted/deactivated → offer still shown (the snapshot is self-contained)
  with a "template may have changed" warning.
- Sprint 5: gap-period transactions after a restore → left mapped to the
  abandoned method's tables; dashboard shows the dismissible
  "transactions from [range] need to be categorized" hint; no auto-remap.
- Sprint 5: client opens the change panel and navigates away → nothing is
  archived; the confirm POST is the only state change.
- Gap 11: coach deleted the entire template's buckets and rebuilt → every
  snapshot bucket is stale; forced restore still works and the dashboard
  shows the divergence banner (the snapshot is self-contained).
- Gap 11: coach removes a bucket no client has targets or mappings for →
  hard-deletes silently, no 409 (clients whose snapshots still carry it see
  the divergence banner, nothing breaks).
- Gap 11: re-index enqueued for a user with 0 transactions → the first
  delivery reads an empty batch, deletes the KV progress key, and completes.
- Gap 11: re-index batch fails mid-job → Queues redelivers the SAME message
  (same cursor); embedding upserts are idempotent, so the batch replays
  safely and the walk resumes where it left off.
- Migration: user prompted but never picked → next `/app` load goes to the
  method picker (the interstitial is never force-shown twice); prompted and
  mid-flow → the dashboard's "Setup in progress" card, no redirect.
- Migration: user with a cancelled subscription → never reaches the guard
  (the middleware subscription gate fires first) and is excluded from the
  cron count.
- Migration: admin/coach loads `/app` → guard skips them (roles never
  budget); household members on an owner's sub are guarded like any consumer
  but not counted by the cron (no own `subscriptions` row).
- Migration: transient D1 failure on the guard read → fail open to the
  dashboard (never a redirect off a failed read); the welcome-back page
  re-validates everything itself, so a stale redirect self-corrects.

## Error states (Gap 7)

Shared error UI lives in `components/errors/` (`MethodNotSetError`,
`AIUnavailableCard`, `SetupIncompleteSection`, `HouseholdInviteError`,
`CoachManagedMethod`, `TemplateUnavailable`, `SetupExpired`) — plain-English
headline (never the word "error"), a reason when safe, a clear next action;
never a stack trace or internal code slug. The `{ error, code?, issues? }`
wire shape is pinned by `apiErrorResponseSchema` in `lib/api/errors.ts`
(with `METHOD_ERROR_CODES` / `HOUSEHOLD_INVITE_ERROR_CODES` constants).
Sentry decisions live with the CALLERS; `captureException`/`log.error`
accept a `fingerprint: string[]` field that overrides stack-trace grouping
(applied in both the consumer-worker capture and the main→consumer
`/__sentry-forward` path).

| State | User sees | Sentry |
|---|---|---|
| Method not set (new user) | Dashboard guard redirects to onboarding; settings card shows `MethodNotSetError` | No — expected |
| Completed setup with unsupported `budget_method` | Dashboard "needs to be reset" card → settings change flow (the repair path; the picker would bounce a completed setup) | Yes — `['method_not_implemented', method]` |
| `MethodNotImplementedError` in AI summaries | Session prep: 503 `ai_unavailable` → "Unable to generate prep" + retry; consumer surfaces: neutral fallback | Yes — `['method_not_implemented', method]` |
| AI summary generation fails | Consumer: quiet `AIUnavailableCard` (auto-retries next load); coach slide-over: retry variant | Yes — `['ai_summary_failure', method]` |
| AI mapping pass writes 0 of ≥10 candidates **and the model ran** (`aiRan`) | Existing "Needs a category" manual list | Yes — `['ai_confidence_degradation', method]` (systemic prompt-degradation signal). NOT fired on budget-exhaustion skip or total batch failure — those are `budget_exhausted_skip` / `batch_failed`. **Envelope (2026-06-22):** additionally requires the rejected picks (`belowThreshold + invalidId` from the mapper's `stats`) ≥ half the attempted rows, so a confident all-`"none"` batch from sparse envelopes stays quiet (was the prior false-positive) |
| Zero-based setup complete but 0 categories | `SetupIncompleteSection` ("finish your setup") in place of the method section | Yes — integrity (only when completed) |
| Custom template missing mid-onboarding (coach connected) | `TemplateUnavailable` full screen, "Message your coach" CTA (no silent bounce to the picker; no-coach still redirects) | Yes — coachId + clientId |
| Custom summary 404 for a completed custom client | Dashboard `TemplateUnavailable`; coach roster shows the "Custom template missing — action needed" badge (derived: method custom + setupComplete + no custom rollup) | Yes — coachId + clientId |
| Method change blocked by coach | `coach_controls_method` toast / `CoachManagedMethod` settings copy | No — audited `method_change.blocked_by_coach` |
| Restore >12 months old | No offer; direct POST 403 `setup_expired` → `SetupExpired` ("start fresh") | No — expected |
| Restore of a coach reset | 403 `not_restorable` | No — expected |
| Household invite expired / redeemed / full / own / already-in-household | Silent redemption failure carries `?household_invite_error=<code>` to `/app`, which renders the `HouseholdInviteError` banner; invite POST returns the same stable codes | No — expired is audited `household.invite_expired` |

Household redemption also enforces **one household at a time** (Gap 7): a
redeemer whose profile already carries a different `household_id` is rejected
with `already_in_household` — no silent household hop.

## Implementing files

Sprint 1 files unchanged, plus:
- `src/db/migrations/0084_coach_methodology_settings.sql` ·
  `0085_invitations_budget_method.sql`
- `lib/budget-methods/{resolve,availability,coach-settings}.ts` ·
  `lib/budget-methods/types.ts` (method info/paths, zero-based schema) ·
  `lib/budget-methods/zero-based/{setup,categorize,prompts}.ts`
- `app/api/coach/settings/methodology/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-method/route.ts`
- `app/api/onboarding/method/route.ts` ·
  `app/api/onboarding/zero-based/{income,categories,complete}/route.ts` ·
  `app/api/zero-based/{summary,mappings}/route.ts`
- `app/(app)/app/onboarding/method/{page,MethodPicker,loading}.tsx` ·
  `app/(app)/app/onboarding/zero-based/{page,ZeroBasedFlow,loading}.tsx`
- `components/dashboard/zero-based/ZeroBasedDashboard.tsx` ·
  `app/(app)/app/page.tsx` (method-aware section) ·
  `app/(app)/app/onboarding/actions.ts` (method-aware redirect)
- `app/(coach)/coach/settings/methodology/{page,MethodologySettingsForm,loading}.tsx`
  · `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx` ·
  `lib/budget-methods/coach-summary.ts` · `lib/coach/invitations.ts` ·
  `lib/email.ts` (`sendClientSetupResetEmail`)
- Skeletons: `components/skeletons/screens/{ZeroBasedOnboardingSkeleton,MethodPickerSkeleton,CoachMethodologySkeleton}.tsx`
- Tests: `__tests__/lib/budget-methods/{status,resolve}.test.ts` ·
  `__tests__/app/onboarding/actions.test.ts`

Sprint 3 files:
- `src/db/migrations/0086_fifty_thirty_twenty.sql` ·
  `0141_fifty_thirty_twenty_pfc_source.sql` (adds `source='pfc'`)
- `lib/budget-methods/fifty-thirty-twenty/{setup,percentages,categorize,prompts,pfc-mapping}.ts`
  · `lib/budget-methods/types.ts` (buckets, pct schema, derived targets) ·
  `lib/budget-methods/availability.ts` (50/30/20 flag)
- `app/api/onboarding/fifty-thirty-twenty/{income,percentages,categories,complete}/route.ts`
  · `app/api/fifty-thirty-twenty/{summary,mappings}/route.ts`
- `app/(app)/app/onboarding/fifty-thirty-twenty/{page,FiftyThirtyTwentyFlow,loading}.tsx`
  · `components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard.tsx`
  · `app/(app)/app/page.tsx` (50/30/20 section)
- `lib/ai/summaries/` (index, router, shared/, one folder per method ×
  4 generators) · callers: `app/api/coach/clients/[clientId]/session-prep/route.ts`,
  `app/api/insights/latest/route.ts`, `lib/anomaly-spending.ts`,
  `src/workers/queue-consumer.ts` (reengage)
- Coach: `lib/budget-methods/coach-summary.ts` (fiftyThirtyTwenty rollup) ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` ·
  `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx`
- Skeletons: `components/skeletons/screens/FiftyThirtyTwentyOnboardingSkeleton.tsx`
- Tests: `__tests__/lib/budget-methods/percentages.test.ts` ·
  `__tests__/lib/ai/summaries-router.test.ts` · status test 50/30/20 cases

Sprint 4 files:
- `src/db/migrations/0087_custom_method.sql`
- `lib/budget-methods/custom/{templates,setup,summary,categorize,prompts,recategorize}.ts`
  · `lib/budget-methods/types.ts` (custom target types, color ramps, custom
  method_data schema; custom joins `IMPLEMENTED_METHODS` +
  `METHOD_ONBOARDING_PATH`) ·
  `lib/budget-methods/availability.ts` (custom flag,
  `coachHasActiveCustomTemplate`, `customAvailableForClient`) ·
  `lib/budget-methods/setup.ts` (`parseCustomMethodData`, custom status arm)
- `app/api/coach/settings/methodology/custom/route.ts` ·
  `app/api/onboarding/custom/{template,income,complete}/route.ts` ·
  `app/api/custom/{summary,mappings}/route.ts` ·
  `app/api/coach/clients/[clientId]/custom-template-override/route.ts`
- `app/(coach)/coach/settings/methodology/custom/{page,CustomTemplateBuilder,loading}.tsx`
  · `app/(app)/app/onboarding/custom/{page,CustomFlow,loading}.tsx` ·
  `components/dashboard/custom/CustomDashboard.tsx` ·
  `app/(app)/app/page.tsx` (custom section)
- `lib/ai/summaries/custom/{session-prep,spending-summary,anomaly-narration,re-engagement}.ts`
  + router registration
- Coach: `lib/budget-methods/coach-summary.ts` (custom rollup) ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` (custom detail) ·
  `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx` (`CustomMiniCards`,
  `CustomDetailSection`, override editor) · `lib/email.ts`
  (`sendClientTemplateUpdatedEmail`)
- Skeletons: `components/skeletons/screens/{CustomTemplateBuilderSkeleton,CustomOnboardingSkeleton}.tsx`
- Tests: `__tests__/lib/budget-methods/custom.test.ts` · status test
  custom factory field

Sprint 5 files:
- `src/db/migrations/0088_method_change.sql`
- `lib/budget-methods/method-change.ts` (changeBudgetMethod,
  findRestorableSetup, restoreArchivedSetup, parseGapReview,
  flagMethodChangeForCoachStmt) · `lib/budget-methods/setup.ts` +
  `lib/budget-methods/coach-summary.ts` (archived_at IS NULL filters;
  partial-index upsert) · `lib/budget-methods/availability.ts` (flags
  removed — custom template gate only) · `lib/hints.ts` (gapReviewHintKey)
- `app/api/budget-method/{route,change/route,restore/route}.ts` ·
  `app/api/coach/clients/[clientId]/acknowledge-method-change/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-method/route.ts` (forceReset →
  archive semantics)
- `app/(app)/app/settings/budget-method/{page,BudgetMethodChanger,loading}.tsx`
  · `app/(app)/app/onboarding/[method]/restore-offer/{page,RestoreOfferActions,loading}.tsx`
  · `app/(app)/app/page.tsx` (setup-in-progress card + gap-review hint) ·
  `app/(app)/app/settings/_components/SettingsNav.tsx`
- Coach: `lib/coach/access.ts` + `lib/coach/roster.ts` +
  `app/(coach)/coach/{page,ClientsTable}.tsx` (methodChangedAt + banner) ·
  `lib/email.ts` (`sendClientMethodChangedEmail`)
- Flag removal: onboarding pages (zero-based, fifty-thirty-twenty, custom,
  method picker), `app/api/onboarding/method/route.ts`, coach methodology
  settings page + routes
- Skeletons: `components/skeletons/screens/RestoreOfferSkeleton.tsx`
- Tests: `__tests__/lib/budget-methods/method-change.test.ts`

Gap 8 + 9 files (2026-06-11):
- `lib/budget-methods/availability.ts` (`customAvailabilityForClient` with
  `requires_coach` / `no_coach_template`) · picker GET + page + welcome-back +
  settings change panel (`unavailableReason` lock copy)
- `lib/budget-methods/mapping.ts` (`resolveTransactionMapping(s)`,
  `refreshTransactionEmbeddings`, `reindexRecentTransactionEmbeddings`) ·
  `lib/ai/embeddings.ts` (transaction embeddings + method-scoped
  `searchTransactions`) · `lib/plaid/sync.ts` (upsert/delete hooks) ·
  `src/workers/cron/vectorize-backfill.ts` (+ daily-cron registration)
- `app/api/app/transactions/search/route.ts` ·
  `app/api/coach/clients/[clientId]/transactions/search/route.ts` ·
  `app/(app)/app/transactions/SmartSearchResults.tsx`
- Tests: `__tests__/lib/budget-methods/mapping.test.ts`

Mapping-rules files (migration 0097, 2026-06-12 — §Mapping rules):
- `lib/budget-methods/mapping-rules.ts` (`dbLearnMappingRuleAndBackApply`,
  `applyMappingRules`) · `lib/categories/match-rule.ts` (`matchMerchantRule`
  generic core, shared with category rules)
- `app/api/{envelope,zero-based,fifty-thirty-twenty,custom}/mappings/route.ts`
  (learn on manual assign) ·
  `lib/budget-methods/{envelope,zero-based,fifty-thirty-twenty,custom}/categorize.ts`
  (rules-before-AI in each `mapUnmapped*`; `dbInsertAi*Mappings` source param)
- `src/db/migrations/0097_method_mapping_rules.sql`

Category-links files (migration 0098, 2026-06-12 — §Category links):
- `lib/budget-methods/category-links.ts` (CRUD, category-change hook,
  lazy-pass matcher, unmapped-only back-apply) ·
  `app/api/method-links/route.ts` (GET/POST/DELETE) ·
  `app/(app)/_actions/transactions.ts` + `app/api/transactions/[id]/route.ts`
  (category-change hook on both write paths) ·
  `app/(app)/app/transactions/MethodBucketChip.tsx` (link-offer toast;
  PickerOptions A-Z + Recent) · `mobile/components/MethodBucketCard.tsx`
  (link-offer alert) · `mobile/lib/api.ts` `api.budgetMethod.methodLinks` ·
  `components/budget/targets/CategoryLinksCard.tsx` + `app/(app)/app/budget/page.tsx`
  (web manager card) ·
  `mobile/app/(app)/settings/budget-targets/category-links.tsx` (+ index row)
  (mobile manager screen)
- `src/db/migrations/0098_method_category_links.sql`
- Tests: `__tests__/lib/budget-methods/category-links.test.ts`

Gap 11 files (2026-06-11 — snapshot validation + durable re-index; no
migration needed: `is_archived` already exists and bucket_id never had an FK):
- `lib/budget-methods/custom/snapshot-validation.ts` (staleSnapshotBuckets,
  validateSnapshotIntegrity) · `lib/budget-methods/custom/setup.ts`
  (snapshot bucket `origin`) · `lib/budget-methods/custom/summary.ts`
  (staleBucketCount) · `lib/budget-methods/custom/templates.ts`
  (targets-aware archival, removedBucketsInUse)
- `lib/budget-methods/reindex.ts` (enqueueVectorizeReindex,
  processVectorizeReindexBatch) · `src/workers/queue-consumer.ts`
  (`vectorize_reindex_user` handler) · `lib/budget-methods/mapping.ts`
  (reindexRecentTransactionEmbeddings removed — superseded by the queue job)
- `app/api/budget-method/{change,restore}/route.ts` (queue enqueue;
  restore `stale_buckets` gate + `force`) ·
  `app/api/coach/settings/methodology/custom/route.ts` (`buckets_in_use` +
  `acknowledge_removals`) ·
  `app/api/coach/clients/[clientId]/custom-template-override/route.ts`
  (origin stamping) · `app/api/custom/summary/route.ts` (staleBucketCount)
- `app/(app)/app/onboarding/[method]/restore-offer/RestoreOfferActions.tsx`
  (restore-anyway flow) · `components/dashboard/custom/CustomDashboard.tsx`
  (divergence banner) ·
  `app/(coach)/coach/settings/methodology/custom/CustomTemplateBuilder.tsx`
  (removal confirm block)
- Tests: `__tests__/lib/budget-methods/snapshot-validation.test.ts`

Existing-user migration files:
- `src/db/migrations/0089_existing_user_setup_migration.sql`
- `lib/budget-methods/migration.ts` (dbMarkSetupPrompted,
  dbMarkMigrationSetupCompleted, recordMigrationCompletionIfAny,
  setupGuardRedirect)
- `app/(app)/app/page.tsx` (dashboard guard) ·
  `app/(app)/app/welcome-back/{page,loading}.tsx` ·
  `app/(app)/app/onboarding/method/MethodPicker.tsx` (reusable
  endpoint/heading/footnote props)
- `app/api/budget-method/initialize/route.ts` · the four method complete
  routes (migration-completion stamping)
- `src/workers/cron/cost-alerts.ts` (checkUsersWithoutBudgetSetup)
- Tests: `__tests__/lib/budget-methods/migration.test.ts`

Gap 2 files (2026-06-11 — household / spouse shared budget; no migration
needed: households + `profiles.household_id` already exist):
- `lib/budget-methods/household.ts` (getBudgetView, getBudgetOwnerId,
  ownerOnlyGuard, requireBudgetOwner) · `lib/budget-methods/resolve.ts`
  (partner view resolves as the owner, choice forced off)
- Owner-scoped reads: `app/(app)/app/page.tsx` (setup read + guard + partner
  banner) · `app/api/{zero-based,fifty-thirty-twenty,custom}/summary/route.ts`
  · `app/api/budget-method/route.ts` (`isSharedBudget` +
  `sharedBudgetOwnerName`) · `app/(app)/app/settings/budget-method/page.tsx`
  (managed-by-owner message)
- Owner-stamped mapping writes: `app/api/{zero-based,fifty-thirty-twenty,custom}/mappings/route.ts`
- Household-aware mapping READS: `lib/budget-methods/mapping.ts`
  (`resolveTransactionMappings` — structure under `getBudgetOwnerId`, mapping
  rows across `getHouseholdReadScope().userIds`)
- `owner_only` guards: `app/api/budget-method/{change,restore,initialize}/route.ts`
  + every `app/api/onboarding/*` write route ·
  `app/(app)/app/onboarding/method/page.tsx` (partner redirect)
- Household membership: `app/api/household/leave/route.ts` (member-initiated
  exit; `owner_cannot_leave`) · audit on invite/remove/leave ·
  `app/(app)/app/settings/HouseholdMembersPanel.tsx` (leave UI)
- Coach: `lib/coach/roster.ts` + `app/(coach)/coach/page.tsx` (`household`
  enrichment) · `app/(coach)/coach/ClientsTable.tsx` (HouseholdBadge) ·
  `lib/coach/invitations.ts` (`household_partner_of_client` block) + both
  invite surfaces · `mobile/components/ui/ClientCard.tsx` (badge)
- Mobile: `mobile/lib/api.ts` (`household.leave`) ·
  `mobile/app/(app)/settings/household.tsx` (leave flow, owner-only invite)
- Errors: `HOUSEHOLD_ERRORS` in `lib/errors/messages.ts`
- Tests: `__tests__/lib/budget-methods/{household,resolve}.test.ts`

Sprint 6 files (Pay Yourself First):
- `src/db/migrations/0093_pay_yourself_first.sql` (`pyf_flagged_transactions`)
- `lib/budget-methods/types.ts` (`pay_yourself_first` in BUDGET_METHODS /
  IMPLEMENTED_METHODS / BUDGET_METHOD_INFO / METHOD_ONBOARDING_PATH,
  `METHOD_PICKER_ORDER`, `PayYourselfFirstMethodData` +
  `payYourselfFirstTargetCents`) · `lib/budget-methods/setup.ts`
  (`parsePayYourselfFirstMethodData`, PYF status-ladder inputs) ·
  `lib/budget-methods/pay-yourself-first/setup.ts` (activity, transfer
  detection, flag helpers) · `lib/budget-methods/mapping.ts` (explicit
  `bucketOrCategory: null` case)
- Routes: `app/api/onboarding/pay-yourself-first/{income,savings-target,complete}/route.ts`
  · `app/api/pay-yourself-first/{summary,flag}/route.ts` ·
  `app/api/pay-yourself-first/upgrade-prompt/dismiss/route.ts` ·
  `app/api/coach/clients/[clientId]/pyf-flag-review/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` (PYF section +
  upgrade cue) · `app/api/budget-method/change/route.ts`
  (`pyf.method_upgraded`)
- Web UI: `app/(app)/app/onboarding/pay-yourself-first/{page,PayYourselfFirstFlow,loading}.tsx`
  · `components/dashboard/pay-yourself-first/PayYourselfFirstDashboard.tsx`
  · `components/skeletons/screens/PayYourselfFirstOnboardingSkeleton.tsx`
- Coach UI: `lib/budget-methods/coach-summary.ts` (PYF enrichment) ·
  `app/(coach)/coach/ClientBudgetPanel.tsx` (`PayYourselfFirstBar`, detail
  section + Mark reviewed) · `app/(coach)/coach/ClientsTable.tsx` ·
  `app/(coach)/coach/settings/methodology/MethodologySettingsForm.tsx`
  (picker order + coach note)
- AI: `lib/ai/summaries/pay-yourself-first/{context,session-prep,spending-summary,anomaly-narration,re-engagement}.ts`
  + router registration
- Analytics: `lib/analytics/track.ts` + `lib/analytics/events.ts` (the five
  `pyf.*` events)
- Mobile: `mobile/app/onboarding/pay-yourself-first.tsx` ·
  `mobile/components/method-dashboard/PayYourselfFirstSection.tsx` ·
  `mobile/components/ui/ClientMethodSummary.tsx` (PYF variant) ·
  `mobile/constants/{budgetMethods,queryKeys}.ts` · `mobile/lib/api.ts`
  (`budgetMethod.payYourselfFirst`) · `packages/shared/types/budget.ts`
  (wire re-exports)

## Budget targets editor (Gap 13 — inline on /app/budget, 2026-06-12)

The middle ground between onboarding (first-time targets) and method change
(starting over): adjust a LIVE setup's targets in place. **Targets are edited
INLINE on the budget surface — one place to edit, next to the numbers they
drive (2026-06-12; the original `/app/settings/budget` page now redirects to
`/app/budget` and its settings-nav row is gone).**

- **Web (2026-06-12 — editing lives IN the dashboards, no separate edit
  section)**: each method dashboard/band takes a `canEdit` prop — true only
  on the `/app/budget` render for the budget owner with a completed setup
  (the home-dashboard renders, partner view, and custom stay read-only).
  With `canEdit`, every method line item carries inline Edit/Delete and the
  list carries an add affordance: envelopes (rename/funding/archive + "+
  Add envelope" in the header), zero-based categories (rename/budget/
  reorder/soft-delete with the orphan flow + per-group "+ Add category" +
  "+ Add a group" + the advisory left-to-assign footer), 50/30/20 ("Edit
  split" sliders on the rings + a "Manage categories" clean-replace section
  below the transactions), Plan Ahead (per-bucket Edit panels on the band
  rows — day-to-day input, bills + funds per-line editors), PYF (Edit on
  the savings block). `BudgetTargetsSection` (RSC in
  `components/budget/targets/`) is now just the monthly-income card plus
  the partner-view / coach-managed-custom notices; it renders nothing
  without a completed setup. The income card broadcasts a
  `compound:budget-targets-saved` window event (`targets-refresh.ts`) on
  save; the self-fetching method dashboards (zero-based / 50/30/20 /
  envelope / PYF) listen and refetch (`?map=0`). Plan Ahead's bucket band
  totals are server props, so its inline saves `router.refresh()`.
  Dashboard mutations refetch their own summary directly. Two summary wire
  fields were ADDED (`.optional()` — mobile contract safe) to carry edit
  state: `monthlyFundingCents` per envelope on `/api/envelope/summary`
  (standing funding ≠ the frozen month snapshot) and `sortOrder` per
  category on `/api/zero-based/summary`; 50/30/20 percentages/categories
  and Plan Ahead bills/funds arrive as server props from the page.
- **Mobile**: the `(app)/settings/budget-targets/` screens (index +
  per-section editors) are reached from an "Edit budget targets" row on the
  Budget tab (rendered only with a completed setup + resolved method); the
  Settings → Money row was removed. The index keeps handling
  partner/custom/PYF notices and routing.
- State read (mobile index): `GET /api/settings/budget`
  (`budgetTargetsStateResponse`); the web section loads the same data
  server-side in the RSC.
- **Access**: completed active setup required (the inline section simply
  doesn't render otherwise — onboarding owns incomplete setups). Custom
  renders read-only ("your coach manages your budget structure") —
  coach-side editing is Sprint 4/Gap 11. Household partners (Gap 2) get a
  read-only notice; every write route carries `requireBudgetOwner`
  (`owner_only`).
- **Pay Yourself First**: the savings target is editable inline on web (the
  Edit affordance on `PayYourselfFirstDashboard`'s savings block → the
  onboarding `POST /api/onboarding/pay-yourself-first/savings-target`,
  which has no already-complete guard and recomputes both derived values on
  every save) — plus on `/app/settings/budget-method` as before. Mobile's
  budget-targets index still routes PYF to the Budget method screen.
- **Income (all methods)**: `PATCH /api/settings/budget/income`
  (`income_invalid` when ≤ $0; `setup_missing` without an active setup;
  `income_synced` when the income is profile-synced — see the Income
  resolution invariant; the card then renders read-only with an "Update in
  Settings" link on web and an "Update in Profile" button on mobile).
  Recompute on save: PYF re-derives `savings_target_cents` +
  `available_to_spend_cents`; envelope re-derives `unfunded_income_cents`
  (`refreshEnvelopeRollup`); 50/30/20 targets stay read-time-derived
  (nothing persisted); Plan Ahead / zero-based dollar targets deliberately
  do NOT move — the zero-based client shows a "review your categories" hint.
- **Plan Ahead**: day-to-day target via
  `POST /api/settings/budget/three-buckets/daytoday`
  (`budget_settings.daytoday_updated`; 409 `method_mismatch` off-method);
  fixed bills + sinking funds reuse the onboarding clean-replace endpoints
  as-is. Removing a fund with saved progress confirms first ("your saved
  amount will be cleared"); removing all bills is allowed.
- **50/30/20**: `POST /api/settings/budget/fifty-thirty-twenty/percentages`
  (same integer/sum-100 contract, `percentages_invalid`;
  `budget_settings.percentages_updated`) and `.../categories` (clean
  replace; `budget_settings.categories_updated`). Bucket changes apply to
  NEW transactions only — past mappings are never remapped (UI carries the
  note); past months' summaries keep the percentages they were viewed under
  (targets derive at read time from CURRENT pct — historical summaries are
  not stored per-month, matching the existing dashboard contract).
- **Zero-based**: inline auto-saving editor — `POST/PATCH/DELETE
  /api/settings/budget/zero-based/categories[/​[categoryId]]`. Unlike
  onboarding, assigned ≠ income is ALLOWED (advisory "left to assign" /
  "over-assigned" only — the user may be mid-adjustment). Every row write
  refreshes the method_data rollup (`refreshZeroBasedRollup`). **Deletion is
  the soft-delete flow**: no current-month mappings → immediate
  (`budget_settings.zb_category_deleted`; past-month mappings never gate);
  current-month mappings + no decision → 409 `transactions_mapped` with the
  count (client renders the inline what-happens-to-them choice); re-call
  with `{ reassignTo }` (re-points this month's mappings —
  `..._deleted_with_remap`, codes `same_category`/`not_found`) or
  `{ orphan: true }` (mappings stay; the aggregation's active-category JOIN
  reads them as unmapped so the dashboard's needs-review list surfaces them
  — `..._deleted_orphaned`). Soft-deleted categories can't receive new
  mappings (mappings route filters `deleted_at IS NULL`); duplicate names
  are allowed (a "Groceries" can exist in two groups).
- **Envelope**: per-envelope add/rename/refund/archive —
  `POST /api/settings/budget/envelope/envelopes` +
  `PATCH/DELETE .../envelopes/[envelopeId]` (see §Envelope Post-setup
  edits). Funding changes apply from NEXT month; archive is always a soft
  delete (history + mappings kept).
- **Coach visibility**: no notification — roster/detail reads recompute from
  the same tables, so target edits simply show up.
- **Out of scope — mid-month "move money" (YNAB-style reallocation)**:
  `zero_based_categories.monthly_budget_cents` is the STANDING monthly
  target; there is no per-month override layer. When users ask for it, build
  a separate `zero_based_monthly_allocations` table — never overwrite the
  standing budget for a one-month adjustment.

Gap 13 files (2026-06-12):
- `src/db/migrations/0094_zero_based_soft_delete.sql` (`deleted_at`)
- `lib/budget-methods/zero-based/setup.ts` (active-only list + mapping JOIN,
  dbInsert/dbUpdate/dbSoftDelete category, refreshZeroBasedRollup,
  listCurrentMonthMappedTxnIds, dbRemapMappings)
- Routes: `app/api/settings/budget/route.ts` (state GET) · `.../income` ·
  `.../three-buckets/daytoday` · `.../fifty-thirty-twenty/{percentages,categories}`
  · `.../zero-based/categories[/​[categoryId]]` ·
  `app/api/zero-based/mappings/route.ts` (deleted_at guard)
- Web UI: inline `canEdit` editing in
  `components/dashboard/{envelope/EnvelopeDashboard,zero-based/ZeroBasedDashboard,fifty-thirty-twenty/FiftyThirtyTwentyDashboard,pay-yourself-first/PayYourselfFirstDashboard}.tsx`
  + `components/budget/plan-ahead/PlanAheadBucketBand.tsx`, plus
  `components/budget/targets/{BudgetTargetsSection,IncomeSection}.tsx`
  + `targets-refresh.ts` + `currency.ts`, rendered from
  `app/(app)/app/budget/page.tsx` (the standalone `*TargetsEditor`
  components were folded into the dashboards and deleted 2026-06-12);
  `app/(app)/app/settings/budget/page.tsx` is now a redirect to
  `/app/budget`
- Mobile: `mobile/app/(app)/settings/budget-targets/{index,income,three-buckets-daytoday,three-buckets-bills,three-buckets-funds,fifty-thirty-twenty-percentages,fifty-thirty-twenty-categories,zero-based-categories}.tsx`
  · `mobile/lib/api.ts` (`budgetMethod.targets.*`, ApiError `body`) ·
  `mobile/constants/queryKeys.ts` (`budgetMethod.targets`) · the
  "Edit budget targets" entry row on `mobile/app/(app)/budget/index.tsx`
  (`budget.tsx` became a folder — `_layout.tsx`/`index.tsx`/`category/[id].tsx`
  — in the 2026-07-10 UI-consistency pass; the entry row moved with it) (the
  Settings → Money row was removed 2026-06-12)
- Schemas: `budgetTargetsStateResponseSchema` +
  `zeroBasedCategoryDeleteResponseSchema` in `schemas/api/responses.ts`
  (re-exported via `packages/shared/types/budget.ts`); the
  `budget_settings.*` audit actions in `lib/audit.ts`

## Mobile parity

The entire consumer + coach surface is REST-first (no Server Actions), so
mobile can consume it as-is. The mobile *screens* (method picker, zero-based
+ 50/30/20 + custom setup flows + dashboards, coach methodology settings +
custom template builder, per-client overrides, session-prep method badge)
are deferred — tracked in `mobile/docs/session-handoff.md` (2026-06-11
notes). Sprint 5's surface follows the same pattern: the REST endpoints
(`GET /api/budget-method`, `POST /api/budget-method/{change,restore}`,
`POST .../acknowledge-method-change`, and the migration's
`POST /api/budget-method/initialize` with its typed
`BudgetMethodInitializeResponse`) are mobile-ready with typed response
schemas; the mobile screens (settings card, change flow, restore offer,
coach banner, welcome-back interstitial) are deferred with the rest of the
budget-method screens. New
wire fields are `.optional()` (`budgetSummary.fiftyThirtyTwenty`,
`budgetSummary.custom`, `budgetSummary.payYourselfFirst`,
`sessionPrep.method`, budget-setup `fiftyThirtyTwenty` + `custom` +
`payYourselfFirst`, `coachClient.methodChangedAt`) so older app
builds degrade.

Sprint 6 ships its mobile screens in the SAME change (full parity, no
deferral): the PYF onboarding flow (`mobile/app/onboarding/pay-yourself-first.tsx`),
the PYF dashboard section (`PayYourselfFirstSection` in the Gap-3 method
router — the flag action is a row tap + action sheet, the codebase's
established row-action idiom, in place of the spec'd swipe gesture), and the
coach client-card PYF variant. The picker needed no mobile change — cards
and order are API-driven.

## Method-aware page surfaces (2026-06-12)

Every consumer page that frames money concepts renders in the viewer's
method's terms — not just the dashboard. Shared seam:
`getMethodPageContext` / `framedMethod` in
[lib/budget-methods/page-context.ts](../lib/budget-methods/page-context.ts)
— one budget-owner-scoped (Gap 2) read of the active setup row (parsed
method_data views included). Page framing keys off the SETUP row like the
dashboard does (the full resolver stays for onboarding routing); only
COMPLETED setups get framing — in-progress/no-setup keeps the generic page.
All method reads on these surfaces are best-effort: a resolution failure
renders the generic page, never a 500.

Per-surface behavior (web page + REST mirror + mobile screen ship together):

- **Budget (`/app/budget` · mobile `(app)/budget`).** PYF REPLACES the
  envelope UI entirely (no categories is the method — savings-target +
  available-to-spend view, the same self-fetching dashboard component/
  section). Zero-based / 50/30/20 / custom / envelope render their method
  view ABOVE the classic envelope tools (mobile: current month only).
  **Classic-tools demotion (2026-06-12):** for a COMPLETED mapping-table
  method (zero-based / 50/30/20 / custom / envelope) whose viewer has ZERO
  classic `budgets` rows for the viewed month, the classic tools
  (PayPeriodCard / ReadyToAssign / BudgetEditor / CategoryTargetsPanel) are
  collapsed behind a "Category budgets (optional)" disclosure (web
  `<details>`; mobile expander card, current month only) — method buckets
  live in their own tables and never seed `categories`/`budgets`, so an
  open empty grid read as unfinished setup next to a populated method
  section. Any classic row for the month keeps the tools expanded (users
  who deliberately run both layers); a `?cover=` deep link arrives
  expanded; never seed the classic grid from method buckets (dual source
  of truth — spend wouldn't track, the page would contradict itself).
  Plan-ahead is exempt: the classic grid IS that method's day-to-day
  surface, and it gets the three-bucket plan band
  (`components/budget/plan-ahead/PlanAheadBucketBand.tsx`; mobile mirror in
  `components/method-dashboard/`, fed by the optional `monthlyIncomeCents`
  + `planAhead` fields on `BudgetMethodSettingsResponse`). Envelope math is
  UNCHANGED — the threshold-alert mirror contract holds.
- **Bucket drill-down (2026-06-22).** Tapping a bucket/envelope/category on a
  mapping-method dashboard opens a slide-over (web
  `components/budget/BucketTransactionsSheet.tsx`) / bottom sheet (mobile
  `mobile/components/BucketTransactionsSheet.tsx`) listing the transactions
  inside it for the live month, via `GET /api/budget/bucket-transactions?bucket_id=`.
  The sheet itself never mutates; tapping a transaction row closes it and
  routes to where the row can be acted on — mobile pushes the transaction
  detail screen (`/(app)/transactions/[id]`), web (no detail route)
  deep-links the merchant-filtered list (`/app/transactions?q=`, the analytics
  idiom).
  Owner-scoped; the sheet's `spentCents` reconciles EXACTLY to the row's
  on-screen spend bar because each method's lister mirrors its own
  `compute*SpendForUsers` filter — **envelope** keeps the "explicit mapping
  wins" rule (all signs, no exclusion clause; refunds shown so the list sums
  to the bar), while **zero-based / custom / 50-30-20** apply `amount_cents>0`
  + `budgetSpendExclusionClause` (refunds + transfers + one-offs never appear,
  matching their bars). Listers: `listEnvelopeMonthTransactions`
  ([lib/budget-methods/envelope/setup.ts](../lib/budget-methods/envelope/setup.ts))
  + [lib/budget-methods/bucket-drilldown.ts](../lib/budget-methods/bucket-drilldown.ts).
  plan_ahead (inferred buckets) and PYF (no buckets) have no drill-down →
  409 `no_drilldown`. Shape `bucketTransactionsResponseSchema`.
- **Transactions (`/app/transactions` · GET /api/transactions · mobile
  list).** Mapping-table methods (zero-based / 50/30/20 / custom / envelope)
  show a per-row method-bucket chip resolved via
  `resolveTransactionMappings` — structure keyed on the budget OWNER, mapping
  rows read across the household (see the §Method SPEND read-split invariant),
  so a partner's own row still resolves its chip. Plan-ahead
  (inference-only) and PYF (no transaction metadata, by design) show
  nothing. Wire: optional `methodBucket` + `methodBucketId` (the assignment
  TARGET — zero-based category id / envelope id / custom bucket id / the
  50/30/20 bucket key) on `transactionSchema`; the single-txn GET mirrors
  both.
- **Inline bucket assignment from the transactions surface (2026-06-12).**
  The chip is an inline PICKER on web
  (`app/(app)/app/transactions/MethodBucketChip.tsx`) and the mobile
  transaction detail gets a "Budget assignment" card
  (`mobile/components/MethodBucketCard.tsx`) — both POST the method's
  existing mappings route (manual wins over AI; partner view may assign,
  Gap 2 — the row persists under the owner). Assignable options come from
  `listAssignableBuckets` (lib/budget-methods/mapping.ts) on web — ACTIVE
  buckets only (soft-deleted zero-based categories / envelopes and archived
  custom snapshot buckets can't receive new mappings; their historical
  mappings still resolve) — and from the method summary payloads on mobile.
  An unmapped row shows an "Assign" affordance; a row mapped to an archived
  bucket pins it in the picker. Categories remain the ledger taxonomy
  underneath — the picker writes the METHOD layer only, never
  `transactions.category_id` (the `kind`/aggregate contract is untouched).
- **Ask (`POST /api/ask`).** The answer prompt gets one method-context line
  (`methodContextLine` in lib/ai/ask.ts — method name + key numbers) and
  the system message instructs method-vocabulary framing. The response
  carries optional `method`/`methodName` and both clients render the
  method badge ("Based on your X budget") under each answer.
- **Monthly reports.** `monthlyReportSchema` gains `method`/`methodName`/
  `methodSummary` (`.default(null)` — legacy R2 payloads must keep
  parsing). `methodSummary` is DETERMINISTIC (`methodReportSummary`) —
  exact numbers, works for AI-opted-out users. Rendered in the web
  expand-to-detail, the mobile report screen, and the PDF template.
  Resolved at generation time — later method changes don't rewrite history.
  - **`showBudgetComparison` (2026-07-01, `.default(true)`).** TRUE only for
    CLASSIC users (no active method) — they alone budget per transaction
    category via the `budgets` table. For every budget METHOD it is FALSE, so
    all four render targets (web `ReportsList`, mobile `[month]`, email
    HTML+text, PDF) suppress the per-category "over/under budget" verdict and
    show spend alone. This is load-bearing because method switches PRESERVE the
    old classic `budgets` rows (raw-data tables are untouched by a method
    change — see §Method changes archive), so a `budgetedCents > 0` guard ALONE
    still leaked a stale verdict (the 2026-07-01 "You Crushed Your Daycare
    Budget / $174 under budget" bug on a PYF user). The renderers gate on the
    flag AND `budgetedCents > 0`; legacy reports (all classic) default true.
  - **`totalSavedCents` is money actually SET ASIDE, not `income − spend`
    (2026-07-01).** The old residual floored to $0 for anyone whose spend
    exceeds declared take-home — most visibly a PYF saver who moved money to
    savings but spent the rest freely ("$0 Saved" while they hit their
    savings-first target). It now uses the shared `savingsRateBasis`
    (lib/savings-rate) crediting the SAME three things the savings-rate card
    does — (1) deliberate savings/investing transfers seen in the ledger
    (`kind='transfer'`, `flow_role IN ('saving','investing')`, outflow leg),
    (2) pre-tax paycheck buckets declared in settings (401k/match/HSA, via
    `loadHouseholdPretax` — never appear as transactions), (3) residual cash
    surplus (surplus − earmarked, so transfers aren't double-counted).
    Method-agnostic; best-effort (falls back to the legacy residual on error).
  - **Headline never invents category-budget wins for a method user.** The
    AI headline prompt is fed the method name + an explicit "does NOT use
    per-category budgets — don't say beat/crushed/over/under any budget"
    instruction, and the deterministic fallback frames off money saved. Same
    for the next-month preview (over-budget category list only for classic).
- **Analytics (`/app/analytics` · GET /api/analytics/method-lens · mobile
  analytics).** Current-month method lens (`computeMethodLens` in
  lib/budget-methods/analytics-lens.ts): 50/30/20 = per-bucket actual vs
  target (+ `unmappedCents`; NEVER runs the AI mapping pass), plan-ahead =
  fixed vs day-to-day actuals vs plan, PYF = spent vs available + target.
  Zero-based/custom/envelope return null BY DESIGN (their dashboards
  already itemize per bucket/envelope).
- **Forecast (lib/forecast-build.ts → web + GET /api/forecast).**
  `methodCommitments` — the method's standing monthly promises (PYF
  savings transfer, plan-ahead sinking set-aside, 50/30/20 savings
  target). Informational overlay ONLY: never subtracted from the
  projection math (observed transfers are already in the wealth/goal
  rows — double-counting would skew the low-balance warning).
- **Goals.** PYF: "built-in first goal" card (the savings target) so users
  don't create a duplicate manual goal (web `components/goals/
  MethodGoalCard.tsx`; mobile via the new optional `payYourselfFirst`
  field on `BudgetMethodSettingsResponse`). Plan-ahead (web only — mobile
  models sinking funds as a goal TYPE, so the cross-link doesn't apply):
  pointer to the budget page's sinking funds.
- **Bills (`/app/bills` · GET /api/bills `planAheadCoverage` · mobile
  bills).** Plan-ahead only: detected active bills vs the fixed-bills
  bucket by normalized merchant (`computePlanAheadBillsCoverage` in
  lib/budget-methods/plan-ahead/bills-coverage.ts — same normalization as
  the mapping inference, so it can't disagree with the method's screens).
  Uncovered bills band: "N bills aren't in your plan".
- **Subscriptions (`/app/subscriptions` · GET /api/insights/recurring
  `planAheadCovered` · mobile subscriptions — 2026-06-12).** Plan-ahead
  only, same coverage helper as Bills: each NON-STALE row gets an
  "In your plan" (teal) / "Not in plan" (amber — the charge eats
  day-to-day; web chip links to the plan editor) chip. Stale rows get no
  chip (coverage is noise on a possibly-cancelled merchant). Wire:
  optional per-merchant `planAheadCovered` boolean on
  `recurringMerchantSchema` — ABSENT for every other method, so older
  servers/clients degrade chip-less.
- **Settings.** Categories + rules pages (both platforms) show the PYF
  explainer (categories feed analytics/taxes/reports, never the budget).
  The pre-cancellation screen names the user's actual method in "what
  you'll keep". (Mobile has no cancel screen — billing is portal-only.)

Wire-contract rule: every new field above is `.optional()` (or
`.default(null)` for stored payload schemas) so older app builds and older
servers degrade instead of failing parse.

### Method-aware system surfaces (2026-06-12, round 2)

Beyond pages, the system-generated surfaces are method-aware too:

- **Budget threshold alerts** ([lib/budget/threshold-alerts.ts](../lib/budget/threshold-alerts.ts)).
  A completed PYF setup REPLACES the envelope alerts with one
  available-to-spend pace alert per tier per month (dedup
  `budget-<tier>-pyf-<YYYY-MM>`), computed with the same
  `computePayYourselfFirstActivityForUsers` the PYF dashboard uses so the
  push can never disagree with the screen. The over-tier copy never shames
  ("your savings target stays untouched"). All other methods keep envelope
  alerts — their envelope rows remain live surfaces. Same
  `inapp_budget_alerts_enabled` + threshold-pct prefs gate both shapes.
- **Spending-anomaly alerts** ([lib/anomaly-spending.ts](../lib/anomaly-spending.ts)).
  The post-sync per-category anomaly detector (category ≥25% above its
  3-month average → in-app + email) is SKIPPED entirely for a completed PYF
  setup — same `getMethodPageContext`/`framedMethod` gate the threshold
  alerter uses. PYF has no transaction categories, so a "Gym is up 268%"
  alert would name a category the user can't see anywhere in their UI (and
  the PYF narration leaked the name despite being told not to). PYF's
  available-to-spend pace alert above is the method's spending heads-up; all
  other methods keep per-category anomaly alerts. (Was a method-blind gap
  until 2026-06-22.)
- **Health score** ([lib/health-score.ts](../lib/health-score.ts) +
  weekly-score cron). The `budgetedCents` ceiling comes from the method's own
  monthly figure, prorated via `prorateMonthlyCents` onto the month-pace
  scoring window (2026-07-13 — was /4 weekly; basis contract:
  [budgets-goals-debts.md](budgets-goals-debts.md) §Budget health score)
  (`methodBudget` →
  [lib/budget-methods/headline-budget.ts](../lib/budget-methods/headline-budget.ts)),
  NOT the legacy `budgets` table — that table is empty for every method
  except Plan Ahead, so zero-based / envelope / 50-30-20 / PYF users were
  graded against a $0 budget. Plan Ahead keeps the budgets-table figure it
  owns. For PYF the `categoryConsistency` sub-score is additionally replaced
  by the savings-transfer signal — `detected` = 25, anything else = NEUTRAL
  12 (best-effort detection must never punish; "not yet recorded" ≠ "not
  done"). Best-effort: a resolution failure keeps the legacy inputs.
  Component keys are stable.
- **Safe-to-spend is the method's number for PYF.** The web dashboard hero,
  `GET /api/mobile/dashboard` (`safeToSpendSource:
  "pay_yourself_first"` optional wire flag → "Available to spend" label +
  arc graded against available-to-spend — its center label reads "N% spent",
  matching the percent-USED number; never "available", which read as "72%
  available" when 72% was gone, the 2026-07-13 report), and the monthly
  report's `safeToSpendCents` all
  substitute available-to-spend (− month spend where it's a remaining
  figure) so a PYF user never sees two competing "what can I spend"
  numbers. Non-PYF behavior unchanged.
- **Monthly report email** now renders the `methodName · methodSummary`
  line (HTML + text), completing the report's four render targets
  (web expand, mobile screen, PDF, email).
- **Weekly insight method badge.** The insight itself was already
  method-routed (summaries router); the cached payload now carries optional
  `methodName` and both clients show "Framed for your X budget" — the
  method-badge rule for AI-generated UI. Pre-existing cached payloads
  simply omit it for the rest of their week.
- **Win of the week.** New `pyf_transfer` win (priority 0, PYF-only):
  fires the week the savings transfer is DETECTED (same best-effort
  detector; non-detected is silence, never a negative). Envelope-derived
  wins naturally skip PYF users (no category budgets).
- **Budget-page nudge copy.** `ReadyToAssign` takes `methodTone` — "give
  every dollar a job" (zero-based vocabulary) only renders for zero-based /
  method-less users; other methods get neutral phrasing. Math unchanged.
- **Coach session brief** ([lib/coach/session-brief.ts](../lib/coach/session-brief.ts)).
  The brief's `categoryAlerts` (and the AI suggested-topics prompt + the
  "steady week" topInsight derived from them) read the legacy `budgets`
  table, which is empty for method clients — so a method client mid-overspend
  showed an empty alert list and a false "no major deviations" headline. When
  the `budgets` path yields nothing, the brief falls back to per-method
  over/under derived from `buildClientBudgetSummaries` (zero-based groups,
  envelope balances, 50/30/20 buckets, custom most-off bucket, PYF
  available-to-spend). Best-effort.
- **Coach roster `budgetHealth`** ([lib/coach/roster.ts](../lib/coach/roster.ts)
  + [app/(coach)/coach/page.tsx](../app/(coach)/coach/page.tsx), kept in
  lockstep). A complete method setup with no `budgets` rows no longer falls
  through to `no_data`; the per-method rollup `status` maps to the health
  badge (`over_budget`/`needs_attention`/`on_track`; not_started/in_progress
  → `no_data`). Plaid gating (needs_reauth, no_connection) is unchanged.
- **Coach "no budget this month" cohort** ([lib/coach/cohorts.ts](../lib/coach/cohorts.ts)).
  "Has a budget" now means a `budgets` row this month OR a completed
  `budget_setup` (any method) — method clients have no `budgets` rows, so
  keying only off that table mis-flagged every one of them into the outreach
  cohort.
- **Coach client summary email** ([app/(app)/_actions/coach.ts](../app/(app)/_actions/coach.ts))
  + **mid-month nudge** ([src/workers/cron/nudge.ts](../src/workers/cron/nudge.ts))
  + **monthly report** ([lib/reports/monthly.ts](../lib/reports/monthly.ts),
  email + PDF) all resolve their budget figure via `methodBudget` / guard the
  per-category over/under on a non-zero budget, so method users never see "$0
  budget", "No budget set", or "$X over budget" on every category
  (2026-06-24). The nudge suppresses the send when no figure resolves.
- **Demo seed** (`npm run seed:demo`) now gives the four demo clients
  varied methods (plan-ahead ×2, 50/30/20, PYF) via `budget_setup` rows —
  method_data-only methods deliberately (zero-based/custom/envelope would
  demo as "missing data" without their tables).
