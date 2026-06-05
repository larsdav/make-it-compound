# Budgets, Goals, Debts & Net Worth

## Purpose

The planning surfaces built on top of transactions: monthly budgets (against
expected income), savings goals, debt tracking/payoff, retirement/interest
projections, and net-worth snapshots. These feed the dashboard, forecast, health
score, and coach views.

## Invariants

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
- **Goal roundup/contribution clamps to target.** `applyRoundupToGoal` /
  `POST /api/goals/[goalId]/roundup` clamps to the goal target and returns
  `{ completed, newTotal }`. Contributions cannot overshoot the target.
- **Net-worth snapshot month is computed server-side.** `POST /api/net-worth/
  snapshot` derives the month on the server, never from the client body.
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
- **All writes go through shared mutation helpers** in `lib/mutations/` and wrap
  the D1 Sessions API (`openWriteSession` + `flushBookmark`) for read-your-writes
  on replicas. See [database-and-migrations.md](database-and-migrations.md). Cache
  invalidation + `revalidatePath` stay in the caller, not the shared helper.

## Data model

- Budgets — per `(user/household, month, category)`. `category_targets` (0059) for
  target amounts.
- `budget_reallocations` (compound-audit) — cover/reallocate audit trail.
- Goals — `goals` table; visual/family/coach extras (0017), starting balance
  (0024); contributions sub-resource.
- Debts — `debts` (0053 debt_payments, 0074 debts_treatment); pay sub-resource
  (`/api/debts/[id]/pay`).
- `planned_cashflow_events` (0035) — planned (non-recurring) income/expense feeding
  expected-income budgeting + forecast.
- `recurring_*` — recurring detection + overrides (0011/0012/0018/0034) feeding
  expected income and the bills page.
- Net worth — monthly snapshots; `account_holdings` (0023) + `fund_metrics`
  (compound-cache, 0022) for investment value.
- `profiles` pretax breakdown (0066) — for retirement/tax projections.

## Flows

- **Budget setup** at `/app/budget`. `PUT /api/budget` (`upsertBudgets`),
  `POST /api/budget/copy-last-month` (`copyLastMonthBudget`),
  `POST /api/budget/cover` (`coverFromCategory`), `DELETE /api/budget/[id]`.
- **Goals** at `/app/goals`: create/update, contribute, roundup. Contribution +
  roundup clamp to target.
- **Debts** at `/app/bills` / debt UI: record payments via `/api/debts/[id]/pay`.
- **Forecast** (`/app/forecast`) projects low weeks; narrative via AI (KV 7d) —
  see [ai-features.md](ai-features.md).
- **Retirement / interest** (`/app/retirement`, `/app/interest`) — projections use
  market data (Yahoo Finance, FMP fallback via `FMP_API_KEY`); failures show "data
  unavailable", never block render.
- **Net worth** — `upsertNetWorthSnapshot` / `/api/net-worth/snapshot`.
- **Reports** — monthly report (`/app/reports`, `/api/reports/monthly`) with AI
  narrative; health score (`/api/health-score/*`).
- **Freedom hero card** (`/app/reports`, `FreedomHeroCard`) — one unified "when
  are you free?" date spanning debt payoff → $0 → financial independence
  ([lib/freedom.ts](../lib/freedom.ts) pure engine, `getFreedomSnapshot` for the
  live inputs). Phase keys off toxic debt only; FI math is a 4%-rule (25× spend)
  future-value-of-annuity. No REST/mobile mirror yet (web reports only).

## Edge cases & rationale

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

## Implemented by

- `lib/budget/`, `lib/savings/`, `lib/interest/`, `lib/funds/`, `lib/reports/`,
  `lib/wins/`
- `lib/freedom.ts` (pure engine) + `lib/freedom-inputs.ts` (`getFreedomSnapshot`);
  `components/app/FreedomHeroCard.tsx`
- `lib/mutations/{budgets,goals,net-worth}.ts` — shared SQL
- `app/(app)/app/{budget,goals,bills,forecast,retirement,interest,reports,
  analytics}` — pages
- `app/(app)/actions.ts` — Server Actions; mirrored by `app/api/{budget,goals,
  debts,net-worth}/*`

## Tests

- `__tests__/` budget/goal/savings/forecast suites (jest)
- `__tests__/lib/freedom.test.ts` (pure engine),
  `__tests__/lib/freedom-contribution.test.ts` (FI contribution sourced from
  gross-savings `totalSavedCents`; one-off exclusion in the spend base)
