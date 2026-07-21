# Budgets, Goals, Debts & Net Worth

## Purpose

The planning surfaces built on top of transactions: monthly budgets (against
expected income), savings goals, debt tracking/payoff, retirement/interest
projections, and net-worth snapshots. These feed the dashboard, forecast, health
score, and coach views.

## Invariants

- **The budget page is method-framed (2026-06-12).** `/app/budget` (and the
  mobile budget screen) resolves the viewer's budget method first
  (`getMethodPageContext`): a completed Pay Yourself First setup REPLACES the
  envelope UI entirely (the method has no categories); zero-based / 50/30/20 /
  custom render their method view above the envelope tools; plan-ahead gets
  its three-bucket plan band. Envelope math itself (`amount_cents +
  rollover_cents`, transfer exclusion, refund netting) is UNCHANGED — the
  threshold-alert mirror below still holds. Detail:
  [budget-methods.md](budget-methods.md) §Method-aware page surfaces.
- **Budgets are set against EXPECTED income, not just landed income.** The budget
  page budgets against expected income (recurring + planned) for the live month,
  not only transactions that have already posted. (See memory
  `budget-expected-income`.)
- **Budget reallocations are audited in `compound-audit`.** The
  `budget_reallocations` table lives in compound-audit (moved by 0021 / dropped
  from core by 0021b). Cover/reallocate operations write there.
- **Cover operation has stable error codes.** `POST /api/budget/cover` /
  `coverFromCategory` returns the exact codes `same_category`, `missing_from`,
  `missing_to`, `insufficient`. Mobile + web depend on these — do not rename.
- **Cover moves both rows in ONE atomic guarded statement.** The debit and
  credit MUST be a single `UPDATE budgets SET amount_cents = CASE … END WHERE
  id IN (from,to) AND (SELECT amount_cents FROM budgets WHERE id = from) >= amt`
  in `dbCoverFromCategory` (lib/mutations/budgets.ts), with success keyed off
  `changes === 2`. Both the Server Action and the API mirror MUST call this
  helper. MUST NOT split it into a two-statement `db.batch([decrement,
  increment])`: D1 rolls a batch back only on a statement *error*, and a guarded
  UPDATE matching zero rows is not an error — so an unconditional credit would
  commit while the guarded debit was a no-op, crediting the destination with
  money never pulled from the source (concurrent insufficient-funds race). The
  `amount_cents` pre-check is only a friendly fast path; the subquery guard is
  authoritative.
- **Goal roundup/contribution clamps to target.** `applyRoundupToGoal` /
  `POST /api/goals/[goalId]/roundup` clamps to the goal target and returns
  `{ completed, newTotal }`. Contributions cannot overshoot the target.
- **Net-worth snapshot is computed server-side — month AND value.** `POST
  /api/net-worth/snapshot` derives the month on the server, and recomputes the
  net-worth/assets/debts from the household's accounts via
  `loadHouseholdNetWorth` ([lib/net-worth.ts](../lib/net-worth.ts)) — it IGNORES
  any client-sent body. This makes the persisted household snapshot identical
  regardless of which client wrote it, and stops a stale mobile build from
  corrupting the shared baseline (the 2026-06-29 fix: mobile had computed net
  worth client-side as "every non-credit/loan account is an asset", diverging
  from `isAssetAccount` for `type='other'` non-property rows). The web dashboard
  still writes its own server-rendered value (trusted server code, same
  canonical reducer), so the two never disagree.
- **Asset/liability classification has one home — and one reducer.** Every
  net-worth asset/debt total uses `isAssetAccount(type, subtype)` /
  `isLiabilityAccount(type)` from
  [schemas/domain/account.ts](../schemas/domain/account.ts) via the shared
  `computeNetWorthFromAccounts(accounts)` reducer — never an inline
  `type === 'credit' || type === 'loan'` check, and never a hand-rolled
  filter/reduce pair. Web imports it from `schemas/domain/account.ts`; mobile
  (which can't reach `@/schemas`) imports the EXACT MIRROR from
  [packages/shared/utils/account.ts](../packages/shared/utils/account.ts), pinned
  identical by `packages/shared/__tests__/account-sync.test.ts`. The mobile
  dashboard account payload therefore carries `subtype` (so `type='other'`
  property/vehicle still classify as assets). Assets = depository + investment +
  the illiquid `property`/`vehicle` subtypes under `type='other'` (migration
  0082, manual valuation); a `type='other'` row without that subtype counts
  toward NEITHER side. Liquid/FI math
  ([lib/freedom-inputs.ts](../lib/freedom-inputs.ts)) deliberately does NOT use
  `isAssetAccount` — illiquid assets MUST NOT enter the 4%-rule projection.
  A `property` account may carry an automated home-value estimate (AVM) that
  updates its `current_balance_cents`; that flows into net worth via
  `isAssetAccount` like any manual value, and stays out of FI math by the same
  rule. See [home-value-integration.md](home-value-integration.md).
- **Subscription creep is derived from the existing scan, never a new query.**
  The subscriptions page's "recurring costs are up $X/mo vs 3 months ago" banner
  is computed by the pure `computeSubscriptionCreep`
  ([lib/subscriptions/creep.ts](../lib/subscriptions/creep.ts)) over the SAME
  6-month transaction window the page already loads for candidate detection —
  the baseline is each non-stale subscription's charge in the month ~3 months
  back, re-priced through the same `monthlyEquivalentCents` cadence math, with
  no-baseline subscriptions counted as new spend. It only renders on a positive
  delta. The creep card shares one adaptive attention row with the price-hike +
  possibly-cancelled rollup cards (1 card = full width, 2 = halves, 3 = thirds
  on lg), and each card is dismissable for the remainder of the calendar month,
  cross-device: dismissals are month-scoped rows in `user_hint_dismissals`
  (key `subscriptions.alert_<creep|price_hikes|stale>.<YYYY_MM>` via
  `subscriptionAlertHintKey` in [lib/hints.ts](../lib/hints.ts), written
  through the existing `dismissHint` action) — a new month is a fresh key, so
  anything still true resurfaces. Display-only (not a REST contract); mobile
  shows the same signals as per-row badges instead — see
  [mobile/docs/web-parity-gaps.md](../mobile/docs/web-parity-gaps.md).
- **Single-debt payoff math has one home.** The per-debt payoff projection AND
  the extra-payment "what if" simulator on the goals/debts page both call
  `calcDebtPayoff(balanceCents, aprBasisPoints, monthlyPaymentCents)` in
  [lib/debts.ts](../lib/debts.ts) — a pure month-by-month amortization (APR in
  basis points → monthly rate, 600-month non-convergence guard, returns null
  when the payment can't outrun the interest). The simulator is the same call
  with `minPayment + extra`. This is distinct from the WHOLE-portfolio
  avalanche/snowball `simulatePayoff` in [lib/freedom.ts](../lib/freedom.ts)
  (the debt-free countdown); do NOT re-implement single-debt amortization inline
  in a component again (it previously lived untested in `GoalsDebtsManager`).
- **Net-worth milestone is derived, never stored.** The celebration banner
  (round-number ladder — $1k/$5k/$10k/$25k/$50k/$100k, then every additional
  $100k — plus a strict all-time high) is computed by the pure detector in
  [lib/milestones/net-worth.ts](../lib/milestones/net-worth.ts) from the
  household's `net_worth_snapshots` rows the dashboard already loads — no new
  table or column. A crossed ladder rung outranks a bare all-time high. The
  detector measures crossings against PRIOR snapshots (excluding the current
  month) so a snapshot upsert can't make the user re-cross a rung. Dismissal is
  per-milestone in KV (`nw_milestone_dismissed:<userId>:<key>`, key = crossed
  cents or `ath`), so a future, higher milestone still surfaces. Web seeds the
  banner from the server render; mobile + the dismiss persistence use
  `GET`/`DELETE /api/milestones/net-worth` (shape:
  `netWorthMilestoneResponseSchema`).
- **The Freedom (FI) projection's monthly contribution MUST come from the same
  gross-savings breakdown as the savings-rate badge.** `getFreedomSnapshot`
  ([lib/freedom-inputs.ts](../lib/freedom-inputs.ts)) sets the FI monthly
  contribution to `resolveGrossSavings(...).breakdown.totalSavedCents` (post-tax
  cash surplus + earmarked saving/investing transfers + pre-tax 401k/match/HSA).
  It MUST NOT re-derive it from `max(0, income − spend) + pretax` — that drops
  earmarked transfers (they wash out of income−spend because transfers are
  excluded from both), which made a ~21% saver show a ~45-year FI date. The rate
  shown on the card and the date are sourced from one breakdown so they can't
  contradict. The FI-number spend base also excludes user-flagged one-offs
  (`excluded_from_rate = 0`), same filter as the rate — a one-off emergency must
  not define 25× recurring spend. Pinned by
  `__tests__/lib/freedom-contribution.test.ts`.
- **Proactive budget-threshold alerts fire on sync, not on page open.** After an
  `incrementalSync` lands new/changed spend, `checkBudgetThresholds`
  ([lib/budget/threshold-alerts.ts](../lib/budget/threshold-alerts.ts)) re-evaluates
  the live-month envelopes and `notify()`s any category that crossed the user's
  configured warning % or went over. The tier decision (`budgetAlertTier`) and
  dedup id (`budgetAlertDedupeId`, `budget-<tier>-<categoryId>-<YYYY-MM>`) are pure
  + pinned by `__tests__/lib/budget/threshold-alerts.test.ts`. The `over` tier
  fires only when spend is **strictly over** the envelope (`ratio > 1`), matching
  the budget page's `spent > budgetAmt` row math — spend landing exactly on the
  limit is at 100%, not over, so the bell never says "over budget" for a row the
  page shows as on-budget. The envelope MUST be
  `amount_cents + rollover_cents` with the same exclusions + refund-netting as
  the budget page — `budgetSpendExclusionClause` (transfers AND user-flagged
  one-offs, 2026-06-12) — or the alert contradicts the row. GET `/api/budget`
  (`lib/budget/envelopes.ts`) uses the same clause; the three surfaces must
  never diverge. **All three fold split shares (2026-07-08):** a split parent's
  `category_id` is NULLed and its per-category amounts live in
  `transaction_splits`, so the direct spend sums miss them — each surface adds
  them back via `loadSplitsInRange(..., { excludeOneOffs: true })` (transfer-
  and income-excluded, so a one-off split never counts against an envelope).
  The budget page, GET `/api/budget` (`lib/budget/envelopes.ts`, current AND
  previous month) and the threshold-alert detector
  (`lib/budget/threshold-alerts.ts`) now ALL do this — no longer the page
  alone. The persisted rollover snapshot (`budgets.rollover_cents`) likewise
  nets prior-month split shares into its leftover computation, so a category
  whose prior-month spend arrived via splits no longer under-counts `spent`,
  over-states `leftover`, and over-credits the carry. Gating + the configurable
  threshold live in `notification_preferences`
  (`inapp_budget_alerts_enabled`, `budget_alert_threshold_pct`). Delivery detail:
  [notifications-and-realtime.md](notifications-and-realtime.md).
  **PYF exception (2026-06-12):** a completed Pay Yourself First setup gets one
  available-to-spend pace alert per tier per month instead of envelope alerts
  (dedup `budget-<tier>-pyf-<YYYY-MM>`, same prefs + tier math, spend from the
  PYF dashboard's own helper) — see
  [budget-methods.md](budget-methods.md) §Method-aware system surfaces.
  **Contextual find-a-coach nudge (2026-06-12):** when the SAME category hits
  the `over` tier in ≥3 of the trailing 4 months (counted from the alerts' own
  deterministic notification ids — no extra bookkeeping), `maybeCoachNudge`
  drops ONE `system` notification (subtype `coach_nudge`, deterministic id
  `coach-nudge-<categoryId>`, once-ever per category) deep-linking to
  `/app/find-a-coach`. Skipped for users with an active coach connection and
  for users who dismissed it (KV `coach_nudge_dismissed:<userId>`,
  dismiss-is-forever). Fires the `coach_directory_contextual_nudge` event
  exactly once — this is the consumer→coach flywheel conversion signal.
- **Pay-period overlay is additive — it never re-keys budgets.** A user's
  `pay_schedules` row (per-user, `frequency` + `anchor_date` + optional
  `amount_cents`) drives the budget page's "this paycheck" card via the pure
  [lib/budget/pay-periods.ts](../lib/budget/pay-periods.ts) engine
  (`currentPayPeriod` / `nextPayDateIso` / `expectedPeriodIncomeCents` /
  `daysLeftInPeriod`, pinned by `__tests__/lib/budget/pay-periods.test.ts`). The
  monthly `budgets` model and every month-keyed aggregate are UNCHANGED — this is
  Tier A (overlay). Re-keying `budgets.month` to a generic period (Tier B) is
  deliberately deferred. CRUD goes through the shared
  [lib/mutations/pay-schedules.ts](../lib/mutations/pay-schedules.ts) helpers,
  called by BOTH the `getPaySchedule`/`savePaySchedule`/`deletePaySchedule` Server
  Actions and the `/api/pay-schedule` REST mirror (shape
  `payScheduleResponseSchema`).
- **Ready-to-Assign surfaces upcoming bills, but never subtracts them.** The
  budget page shows recurring bills + planned expense events still due this month
  ("📅 $X in bills still due") as an INFORMATIONAL line under Ready-to-Assign
  ([lib/budget/upcoming-reserved.ts](../lib/budget/upcoming-reserved.ts),
  `computeUpcomingReserved`). It MUST NOT reduce the give-every-dollar
  `leftToAssign` figure — recurring bills are usually also budgeted categories, so
  subtracting them would double-count the same dollars. Sources are pre-deduped
  against landed spend by their producers: `getRecurringForUser` returns only
  merchants not yet charged this month; planned events are counted only for
  `kind='expense'` dated today→month-end (so an earlier-in-month planned event
  that already posted isn't reserved on top of its real row). Live month only.
  Pinned by `__tests__/lib/budget/upcoming-reserved.test.ts`.
- **Overspend "Cover" is reachable from outside the budget page.** Over-budget
  alerts and the dashboard `BudgetAlertsCard` link to
  `/app/budget?cover=<categoryId>`; `BudgetEditor` reads that param and auto-opens
  the (already-existing) `CoverFromCategoryModal` pre-targeted, but only when the
  category is genuinely overspent (guards a refund race). The cover mutation itself
  is unchanged — still the atomic `dbCoverFromCategory` with stable error codes.
- **All writes go through shared mutation helpers** in `lib/mutations/` and wrap
  the D1 Sessions API (`openWriteSession` + `flushBookmark`) for read-your-writes
  on replicas. See [database-and-migrations.md](database-and-migrations.md). Cache
  invalidation + `revalidatePath` stay in the caller, not the shared helper.

## Data model

- Budgets — per `(user/household, month, category)`. `category_targets` (0059) for
  target amounts. Targets have a full REST mirror (`GET`/`PUT`/`DELETE
  /api/budget/targets`, 2026-06-12) sharing `lib/mutations/category-targets.ts`
  with the Server Actions; GET computes progress server-side from the
  category's current-month rollover carry (`lib/category-targets.ts` math).
- `budget_reallocations` (compound-audit) — cover/reallocate audit trail.
- Goals — `goals` table; visual/family/coach extras (0017), starting balance
  (0024); contributions sub-resource.
- Debts — `debts` (0053 debt_payments, 0074 debts_treatment); pay sub-resource
  (`/api/debts/[id]/pay`).
- **Debts are a household-shared resource (0010): EVERY verb scopes to the
  household, not the bare creator.** `GET/POST/PATCH/DELETE /api/debts[/​[id]]`
  must match the web Server Actions — `POST` stamps `household_id` (via
  `getHouseholdKey`) and the read/update/delete use
  `sharedResourceWhere(householdId, user.id)`. A user-scoped REST write makes a
  partner-created debt invisible to the other spouse (POST) or 404s a partner who
  can SEE the debt but tries to edit it (PATCH/DELETE) — the 2026-06-29 DRY-1/DRY-2
  fix, pinned by `__tests__/app/api/debts-household-scope.test.ts`.
- **The `treatment` override (0074) and the account-link snapshot ride EVERY
  debt writer, web and REST alike (2026-07-08).** Both the Server Actions and
  the REST mirror accept `treatment` (`"auto"|"payoff"|"strategic"`); the shared
  `normalizeDebtTreatment` ([lib/mutations/debts.ts](../lib/mutations/debts.ts))
  stores `"auto"`/null as NULL so only an explicit payoff/strategic choice
  persists (REST previously omitted the field — mobile could never set/clear the
  freedom-classification override). Setting/changing `accountId` on ANY writer
  re-snapshots `starting_balance_cents` from that account's current balance, and
  unlinking clears it — `PATCH /api/debts/[id]` previously skipped the
  recompute, leaving the snapshot anchored to the previous account's balance.
  `GET /api/debts` list rows include `treatment` (optional on the wire for older
  builds).
- **Three writers of the `debt_payments` / `savings_goal_contributions`
  ledgers:** manual entry (the pay/contribute routes), merchant auto-links
  (`transaction_links`, 0057 — applied at Plaid sync, never reversed), and
  bucket→goal/debt links (`method_bucket_target_links`, 0099 — applied when a
  transaction is mapped into a linked envelope/zero-based category and
  **REVERSED when it is remapped away**; those rows carry
  `applied_via='bucket_link'`, the only rows reversal may delete). Both
  auto-apply writers share the `source_transaction_id` unique indexes
  (idempotency + cross-system double-apply guard), skip account-linked
  targets (derived balance), and use `resolveLinkAmount`
  (full/fixed/APR-principal). Reversal restores the debt balance (uncapped
  add-back) and floors goal progress at 0. Full contract:
  [budget-methods.md](budget-methods.md) §Bucket → goal/debt links.
- `planned_cashflow_events` (0035) — planned (non-recurring) income/expense feeding
  expected-income budgeting + forecast.
- `pay_schedules` (0078) — per-user paycheck cadence (frequency, anchor date,
  optional per-check amount) for the budget page's pay-period overlay. Personal,
  not household-shared.
- `recurring_*` — recurring detection + overrides (0011/0012/0018/0034) feeding
  expected income and the bills page.
- Net worth — monthly snapshots; `account_holdings` (0023) + `fund_metrics`
  (compound-cache, 0022) for investment value.
- `profiles` pretax breakdown (0066) — for retirement/tax projections.

## Flows

- **Budget setup** at `/app/budget`. `PUT /api/budget` (`upsertBudgets`),
  `POST /api/budget/copy-last-month` (`copyLastMonthBudget`),
  `POST /api/budget/cover` (`coverFromCategory`), `DELETE /api/budget/[id]`.
  `GET /api/budget` rows carry server-computed `spentCents` AND
  `previousMonthSpentCents` (same envelope math, prior-month window — feeds
  the mobile MoM trend chip); the math lives in `lib/budget/envelopes.ts`,
  shared with the coach read-only mirror
  `GET /api/coach/clients/[clientId]/budget`.
- **Goals** at `/app/goals`: create/update, contribute, roundup. Contribution +
  roundup clamp to target.
- **Debts** at `/app/bills` / debt UI: record payments via `/api/debts/[id]/pay`.
- **Forecast** (`/app/forecast`) projects low weeks; narrative via AI (KV 7d) —
  see [ai-features.md](ai-features.md).
- **Retirement / interest** (`/app/retirement`, `/app/interest`) — projections use
  market data (Yahoo Finance, FMP fallback via `FMP_API_KEY`); failures show "data
  unavailable", never block render. **Current per-share price + value precedence:**
  the retirement holdings list (and the `/api/funds/holdings` mirror) shows the
  Plaid-synced `account_holdings.institution_price_cents` /
  `institution_value_cents` first (authoritative for connected holdings), falling
  back to the `fund_metrics` FMP cache `latest_price_cents` only when Plaid has no
  price (manual holdings, or symbols FMP doesn't cover). The FMP cache is the
  source of CAGR/volatility for the growth projection regardless — a holding can
  have a live current price (Plaid) while its growth band stays "not yet projected"
  until CAGR is fetched. (Before 2026-06-15 the page read price ONLY from the FMP
  cache, so Plaid-synced 401(k)/brokerage holdings showed no current price.)
- **Net worth** — `upsertNetWorthSnapshot` / `/api/net-worth/snapshot`.
- **Reports** — monthly report (`/app/reports`, `/api/reports/monthly`) with AI
  narrative; health score (`/api/health-score/*`). The monthly cron also stores a
  downloadable PDF per report (`/api/reports/monthly/[month]/pdf`, linked from the
  page + email); list items carry `hasPdf`. Each expanded report also offers a
  **Share snapshot** action (`components/app/ShareReportButton`): a branded
  screenshot-friendly card + Web Share / clipboard of a caption built by the pure
  `buildShareSummary` ([lib/reports/share-summary.ts](../lib/reports/share-summary.ts)).
  The caption is privacy-light by design — it leads with the savings rate + win,
  not raw income — so a casual share doesn't leak exact balances.
- **Freedom hero card** (`/app/reports`, `FreedomHeroCard`) — one unified "when
  are you free?" date spanning debt payoff → $0 → financial independence
  ([lib/freedom.ts](../lib/freedom.ts) pure engine, `getFreedomSnapshot` for the
  live inputs). Phase keys off toxic debt only; FI math is a 4%-rule (25× spend)
  future-value-of-annuity. No REST/mobile mirror yet (web reports only).

## Edge cases & rationale

- **Milestone celebrations (2026-07-07, growth WS-4).** Every goal seam that
  flips `status='completed'` (contribute route, contribution-edit recompute,
  round-up route + web round-up action) also fires `celebrateGoalProgress`
  ([lib/celebrations.ts](../lib/celebrations.ts)) — bell + push for completion
  and the 50% crossing, once-ever per goal via deterministic dedupe ids, gated
  by `milestones_enabled`. Debt payments (pay + payment-edit routes) fire
  `celebrateDebtPaidOff` when a manual debt's balance crosses to 0. NOTE:
  transaction-links and bucket target-links increment
  `goals.current_amount_cents` WITHOUT flipping status (pre-existing) — they
  deliberately don't celebrate either; if link-driven completion is ever
  added, route it through the same helper. Full contract:
  [notifications-and-realtime.md](notifications-and-realtime.md) §Milestone
  celebrations.
- **Market-data fallback chain.** Projection cards try Yahoo, then FMP
  `/stable/profile` if Yahoo is empty. Without `FMP_API_KEY`, Yahoo failures
  surface as "data unavailable" — they must never throw into the page.
- **Savings rate depends on category `kind`.** Goals/debts that move money are only
  excluded from spending if their category is `kind='transfer'`. See
  [transactions-and-categorization.md](transactions-and-categorization.md).
- **Budget health score is deliberately forgiving and encouraging**
  ([lib/health-score.ts](../lib/health-score.ts)). Four 0–25 sub-scores: spending
  vs budget (full marks up to 10% over, 5-pt floor past 40% over), savings rate
  (honest real rate, tops out at 20% — see [lib/savings-rate.ts](../lib/savings-rate.ts)),
  category consistency (partial credit: 8 under / 5 within 15% over / 2-pt floor),
  engagement (manual action 25, login 20). Bands: excellent ≥75, solid ≥55,
  mixed ≥35. The narrative ([lib/ai/health-narrative.ts](../lib/ai/health-narrative.ts))
  opens on the user's strongest area and only lower bands get a single
  forward-looking nudge framed as an opportunity, never a criticism. Curve/band
  numbers are a behavioral contract — `__tests__/lib/health-score-scoring.test.ts`
  pins them; update both together.
  - **Money factors grade the MONTH'S PACE, not the prior week (2026-07-13).**
    Spending, savings, and category consistency sum spend over the scoring
    window from `scoreWindowFor(scoreDate)`: month-to-date (the 1st →
    scoreDate) normally, or the PREVIOUS FULL MONTH when the score Monday
    lands in a month's first `MIN_MTD_DAYS` (7) days — too few days to grade
    fairly, and "how did last month end up" is the natural question then.
    Monthly figures (take-home, pretax, gross, budgets, method ceilings) are
    prorated onto the window via `prorateMonthlyCents` (monthly × windowDays /
    days-in-that-month; a previous-month window prorates to exactly ×1). The
    `budgets` month filter and the PYF transfer-detection month follow the
    WINDOW's month, not the score date's. Rationale: users watch "13 days
    into July, am I on plan?"; the old single-week basis punished whichever
    week the monthly bills clustered in (car payment + daycare + a medical
    bill in one week read as an "85% overshoot") and whiplashed scores 30+
    points week to week. Engagement stays weekly; cadence is unchanged (one
    row per user per Monday); deltas across the month rollover compare
    "last month's close" vs "new month's pace" (accepted).
  - **Every score row persists its explanation (2026-07-13).** `scoreOneUser`
    writes the raw facts (`ScoreExplanation`: window bounds + `basis`, spent
    vs budget cents, take-home, pretax, real savings-rate %, top-3 categories
    AND top-5 individual transactions (merchant/description, date, amount)
    with REAL category names — resolved from `categories`, never
    "Uncategorized" for merely unbudgeted ones — method slug, PYF transfer
    status, engagement flags) as a nested `inputs` key inside the
    `components` JSON column. Readers MUST parse via `parseStoredComponents`
    (one splitter for the route + the server seed) and treat `explanation` as
    nullable — rows written before 2026-07-13 have no `inputs`. The dashboard
    modal renders per-factor plain-English dollar lines, "Biggest spending
    areas", and "Largest purchases" from it (bare sub-scores remain the
    fallback for old rows), and the lazy AI narrative grounds its sentence in
    the same facts. A score surface must never show a sub-score number
    without its explanation when one is stored — the opaque "5 / 25"
    breakdown is what this exists to fix.
  - **Narrative is INFORMATIONAL ONLY and FACTS-GROUNDED ONLY (2026-07-13).**
    The AI narrative and the deterministic fallbacks state what happened — no
    advice, no nudges, no imperatives, no hype superlatives, and the sentence
    must be consistent with the score (the incident: a 47-score row's
    persisted narrative opened "you crushed it" and appended a spending tip).
    A row WITHOUT a persisted explanation gets the deterministic fallback
    with NO model call — a facts-free prompt made the model invent dollar
    figures ("$1,200 engagement savings" / "$1,500 shortfall", same-day
    report); with facts, the prompt forbids figures not present in them.
    Enforced three ways: the no-facts short-circuit + `NARRATIVE_REJECT` in
    [lib/ai/health-narrative.ts](../lib/ai/health-narrative.ts) (rejects
    advice/hype wording post-generation → fallback), and `scoreOneUser`'s
    upsert NULLs a persisted narrative whenever a re-run changes the score,
    so a stale sentence never describes a number the row no longer holds.
    Guarded by `__tests__/lib/ai/health-narrative.test.ts`.
- **Dashboard hero explains its numbers (2026-07-13).** Two companions to the
  health-score explanation rule, same philosophy (informational, real dollars,
  no digging):
  - **Month-pace meter** — the hero's spending cell frames month-to-date spend
    against the monthly plan prorated to today (`computeMonthPace`,
    [lib/budget/month-pace.ts](../lib/budget/month-pace.ts) — pure, tested;
    rendered by `MonthPaceMeter`). The plan is METHOD-AWARE via `methodBudget`
    (available-to-spend for PYF, assigned income for zero-based, funded total
    for envelope, …) with the legacy `budgets`-table total as the classic
    fallback — before this, method users saw "No budget set"/a slogan. Copy is
    arithmetic only ("$X over pace for day N", "≈ $Y/day stays on plan") — the
    same month-pace basis the health score grades, so the two surfaces can
    never tell different stories. The meter is aria-hidden decoration; every
    figure is in text.
  - **Safe-to-spend breakdown** — the hero "?" is a tap-to-open popover
    (`SafeToSpendBreakdown`) listing the actual line items (income − spent −
    upcoming bills − goal earmarks; PYF: income − savings target = spending
    room − spent), replacing the hover-only `title` tooltip that described the
    formula without the user's dollars. `computeSafeToSpend`
    ([lib/budget/safe-to-spend.ts](../lib/budget/safe-to-spend.ts)) returns the
    parts (`upcomingBillsCents`/`earmarkedMonthlyCents`/`pyfAvailableCents`/
    `pyfSavingsTargetCents`/`pyfSpentCents`) so the mobile mirror
    (`safeToSpendBreakdown` on `GET /api/mobile/dashboard`, optional) shares
    them without re-deriving. A PYF breakdown's "spent" line uses
    `pyfSpentCents` (budget-judgment spend, one-offs excluded — see
    [budget-methods.md](budget-methods.md) §Pay Yourself First), never the
    cash-flow total, so the lines always sum to the hero figure.
  - **Extended to the other money headers (2026-07-13):** the budget page's
    overall remaining bar gains a today tick + a pace caption for the LIVE
    month only (`pace` prop computed server-side in budget/page.tsx from the
    same rollover-inclusive totals the bar shows; null for past months — the
    bar's fill color keeps its usage semantic, rose only when the whole
    budget is blown), and the analytics header shows the honest mid-month
    comparison — "{Month} so far: $X spent · ▲N% vs $Y by day D of {last
    month}" — spend through the SAME day of each month (clamped to shorter
    months), never a raw full-month total against a partial month. Both are
    display-only (no REST contract).

## Implemented by

- `lib/budget/`, `lib/savings/`, `lib/interest/`, `lib/funds/`, `lib/reports/`,
  `lib/wins/`
- `lib/freedom.ts` (pure engine) + `lib/freedom-inputs.ts` (`getFreedomSnapshot`);
  `components/app/FreedomHeroCard.tsx`
- `lib/mutations/{budgets,goals,net-worth}.ts` — shared SQL
- `lib/budget/threshold-alerts.ts` — proactive budget-alert tier engine +
  `checkBudgetThresholds` (called from `lib/plaid/sync.ts` incrementalSync)
- `lib/budget/upcoming-reserved.ts` — `computeUpcomingReserved` (Ready-to-Assign
  "still due this month" line); `components/app/ReadyToAssign.tsx` renders it
- `lib/budget/pay-periods.ts` (pure engine) + `lib/mutations/pay-schedules.ts`
  (shared SQL) + `app/(app)/app/budget/PayPeriodCard.tsx` (overlay UI);
  `getPaySchedule`/`savePaySchedule`/`deletePaySchedule` in `app/(app)/_actions/profile.ts`
  mirrored by `app/api/pay-schedule/route.ts`
- `app/(app)/app/{budget,goals,bills,forecast,retirement,interest,reports,
  analytics}` — pages
- `app/(app)/_actions/{budget,goals,debts,accounts}.ts` — Server Actions (split by
  domain from the former `actions.ts`; re-exported via the `app/(app)/actions.ts`
  barrel); mirrored by `app/api/{budget,goals,debts,net-worth}/*`

## Tests

- `__tests__/` budget/goal/savings/forecast suites (jest)
- `__tests__/lib/freedom.test.ts` (pure engine),
  `__tests__/lib/freedom-contribution.test.ts` (FI contribution sourced from
  gross-savings `totalSavedCents`; one-off exclusion in the spend base)
