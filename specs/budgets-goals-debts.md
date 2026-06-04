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

## Edge cases & rationale

- **Market-data fallback chain.** Projection cards try Yahoo, then FMP
  `/stable/profile` if Yahoo is empty. Without `FMP_API_KEY`, Yahoo failures
  surface as "data unavailable" — they must never throw into the page.
- **Savings rate depends on category `kind`.** Goals/debts that move money are only
  excluded from spending if their category is `kind='transfer'`. See
  [transactions-and-categorization.md](transactions-and-categorization.md).

## Implemented by

- `lib/budget/`, `lib/savings/`, `lib/interest/`, `lib/funds/`, `lib/reports/`,
  `lib/wins/`
- `lib/mutations/{budgets,goals,net-worth}.ts` — shared SQL
- `app/(app)/app/{budget,goals,bills,forecast,retirement,interest,reports,
  analytics}` — pages
- `app/(app)/actions.ts` — Server Actions; mirrored by `app/api/{budget,goals,
  debts,net-worth}/*`

## Tests

- `__tests__/` budget/goal/savings/forecast suites (jest)
