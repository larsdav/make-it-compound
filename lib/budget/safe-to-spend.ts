/**
 * Safe-to-Spend — the single canonical computation of the dashboard hero figure.
 *
 * "Safe to spend" is this month's income minus what's already spent, minus the
 * money that ISN'T really free: upcoming-but-unseen recurring bills and the
 * required monthly progress toward each active goal (earmarked). It is the one
 * spendable number the home screen shows.
 *
 * This was previously duplicated inline in app/api/mobile/dashboard/route.ts
 * (and the web hero RSC). It now lives here as the single source of truth so
 * the mobile dashboard, the web hero, and the daily push notification
 * (src/workers/cron/daily-safe-to-spend.ts) can never drift — the push must
 * always show the same number the app does.
 *
 * Math contract (must stay identical to the web dashboard hero,
 * app/(app)/app/page.tsx):
 *   • Month boundaries use the profile's preferred timezone.
 *   • Spend/income are transfer-excluded — spend = positive rows,
 *     income = |negative rows|.
 *   • safeToSpend = income − spend − upcomingBills − earmarkedMonthly.
 *   • Pay Yourself First overrides the formula: the method defines one
 *     spendable number (available-to-spend − month spend), so PYF clients never
 *     see a second, conflicting estimate. The setup row is the budget OWNER's
 *     (Gap 2 — household shares one budget). The spend the override subtracts
 *     is BUDGET-JUDGMENT spend (`budgetSpendExclusionClause` — one-off rows
 *     with excluded_from_rate = 1 don't count), the same basis as the PYF
 *     dashboard (computePayYourselfFirstActivityForUsers) and the PYF pace
 *     alert — NOT the transfer-only cash-flow total above. Before 2026-07-21
 *     it used the cash-flow total, so marking a transaction one-off made the
 *     push/hero disagree with the budget page at the same instant.
 *
 * Binding-first (takes CompoundEnv) so it runs identically in the Next.js
 * worker (REST route) and the consumer/cron worker (daily push producer).
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  getHouseholdReadScope,
  householdScopeSql,
  type HouseholdReadScope,
} from "@/lib/household";
import {
  getCashflowExcludedCategoryIdsForUsers,
  transferExclusionClause,
  budgetSpendExclusionClause,
} from "@/lib/categories/system";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import { getRecurringForUser } from "@/lib/recurring";
import { computeEarmarked } from "@/lib/budget/earmarked";
import { ledgerForUser } from "@/lib/db/ledger";

export interface SafeToSpend {
  safeToSpendCents:  number;
  safePerDayCents:   number;
  safeToSpendSource: "default" | "pay_yourself_first";
  /** Transfer-excluded month totals — returned so callers don't re-derive them. */
  totalIncomeCents:  number;
  totalSpentCents:   number;
  /** Days left in the month (incl. today), profile-timezone aware, floored at 1. */
  daysLeft:          number;
  /** Raw budget_method of the owner's active setup, or null (for analytics reuse). */
  budgetMethod:      string | null;
  /** Breakdown line items (2026-07-13) — returned so the mobile dashboard can
   *  mirror the web hero's tap-to-see-the-math popover without re-deriving. */
  upcomingBillsCents:    number;
  earmarkedMonthlyCents: number;
  /** Set only when the PYF override produced the figure. */
  pyfAvailableCents:     number | null;
  pyfSavingsTargetCents: number | null;
  /** Budget-judgment month spend (one-offs excluded) the PYF override
   *  subtracted — the "spent" line of a PYF breakdown MUST use this, not
   *  totalSpentCents, or the breakdown won't sum to safeToSpendCents. */
  pyfSpentCents:         number | null;
}

export interface SafeToSpendInputs {
  /** Pre-fetched household scope (the route already has it — avoids a re-read). */
  scope?:    HouseholdReadScope;
  /** Pre-fetched profile timezone. Pass `null` for UTC; omit to fetch it. */
  timezone?: string | null;
  /**
   * Pre-computed transfer-excluded month totals. The dashboard route already
   * scans the month's transactions (for top categories), so it supplies these
   * to avoid a second scan. The cron omits them and the helper runs its own
   * lightweight SUM.
   */
  totals?:   { totalIncomeCents: number; totalSpentCents: number };
}

interface GoalRow {
  id:                     string;
  name:                   string;
  type:                   string;
  target_amount_cents:    number;
  current_amount_cents:   number;
  target_date:            string | null;
  account_id:             string | null;
  starting_balance_cents: number | null;
  account_balance_cents:  number | null;
}

/**
 * Compute the Safe-to-Spend figure for `userId`. Self-contained: resolves the
 * household scope, timezone, month totals, upcoming bills, earmarked goals, and
 * the PYF override on its own when the caller doesn't pre-supply them.
 */
export async function computeSafeToSpend(
  userId: string,
  env:    CompoundEnv,
  inputs: SafeToSpendInputs = {},
): Promise<SafeToSpend> {
  const scope = inputs.scope ?? (await getHouseholdReadScope(userId, env));

  let timezone = inputs.timezone;
  if (timezone === undefined) {
    const prof = await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
      .catch(() => null);
    timezone = prof?.preferred_timezone ?? null;
  }

  const { monthStart, monthEnd } = getMonthBoundaries(timezone);

  // Transfer-excluded month totals. spend = Σ positive rows, income = Σ |neg|.
  let totalIncomeCents: number;
  let totalSpentCents:  number;
  if (inputs.totals) {
    ({ totalIncomeCents, totalSpentCents } = inputs.totals);
  } else {
    const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
    const xSc  = transferExclusionClause(transferIds);
    const txnSc = householdScopeSql(scope, "user_id");
    const row = await ledgerForUser(userId, env)
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0)  AS spent,
           COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
      )
      .bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds)
      .first<{ spent: number; income: number }>();
    totalSpentCents  = row?.spent  ?? 0;
    totalIncomeCents = row?.income ?? 0;
  }

  // Upcoming unseen bills + earmarked goal progress run concurrently.
  const goalSc = householdScopeSql(scope, "user_id");
  const [upcoming, goalsRes] = await Promise.all([
    getRecurringForUser(userId, env, timezone),
    env.DB_CORE
      .prepare(
        `SELECT g.id, g.name, g.type, g.target_amount_cents, g.current_amount_cents,
                g.target_date, g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE ${goalSc.whereClause.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")}
           AND g.status = 'active' AND g.archived_at IS NULL`,
      )
      .bind(...goalSc.binds)
      .all<GoalRow>(),
  ]);

  const upcomingBillsTotal = upcoming.reduce((s, r) => s + (r.typicalCents ?? 0), 0);
  const earmarked = computeEarmarked(
    (goalsRes.results ?? []).map((g) => ({
      id:                g.id,
      name:              g.name,
      type:              g.type,
      targetAmountCents: g.target_amount_cents,
      currentAmountCents:
        g.account_id && g.account_balance_cents !== null
          ? Math.max(0, g.account_balance_cents - (g.starting_balance_cents ?? 0))
          : g.current_amount_cents,
      targetDate: g.target_date,
    })),
  );

  let safeToSpendCents  = totalIncomeCents - totalSpentCents - upcomingBillsTotal - earmarked.totalMonthlyCents;
  let safeToSpendSource: SafeToSpend["safeToSpendSource"] = "default";

  // PYF override — read the budget OWNER's active setup row (Gap 2).
  const setupRow = await env.DB_CORE
    .prepare(
      "SELECT budget_method, completed_at, method_data FROM budget_setup WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL LIMIT 1",
    )
    .bind(scope.ownerId ?? userId)
    .first<{ budget_method: string; completed_at: string | null; method_data: string | null }>()
    .catch(() => null);

  let pyfAvailableCents:     number | null = null;
  let pyfSavingsTargetCents: number | null = null;
  let pyfSpentCents:         number | null = null;
  if (setupRow?.budget_method === "pay_yourself_first" && setupRow.completed_at) {
    const { parsePayYourselfFirstMethodData } = await import("@/lib/budget-methods/setup");
    const pyf = parsePayYourselfFirstMethodData(setupRow.method_data);
    if (pyf.available_to_spend_cents > 0) {
      // Budget-judgment spend for the override (see the math contract above):
      // one-off rows don't count against available-to-spend, matching the PYF
      // dashboard and pace alert. This is a separate sum from totalSpentCents
      // on purpose — that figure stays the cash-flow total callers display.
      // getCashflowExcludedCategoryIdsForUsers is React.cache'd, so inside a
      // request this re-resolve is free even when `inputs.totals` skipped it.
      const judgmentIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
      const jSc    = budgetSpendExclusionClause(judgmentIds);
      const jTxnSc = householdScopeSql(scope, "user_id");
      const jRow = await ledgerForUser(userId, env)
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) AS spent
           FROM transactions
           WHERE ${jTxnSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${jSc.sql}`,
        )
        .bind(...jTxnSc.binds, monthStart, monthEnd, ...jSc.binds)
        .first<{ spent: number }>();
      pyfSpentCents         = jRow?.spent ?? 0;
      safeToSpendCents      = pyf.available_to_spend_cents - pyfSpentCents;
      safeToSpendSource     = "pay_yourself_first";
      pyfAvailableCents     = pyf.available_to_spend_cents;
      pyfSavingsTargetCents = pyf.savings_target_cents;
    }
  }

  // Days left including today, in the profile timezone's month.
  const lastDay = Number(monthEnd.slice(8, 10));
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone ?? "UTC",
    day:      "2-digit",
  }).format(new Date());
  const daysLeft = Math.max(1, lastDay - Number(today) + 1);
  const safePerDayCents = Math.round(safeToSpendCents / daysLeft);

  return {
    safeToSpendCents,
    safePerDayCents,
    safeToSpendSource,
    totalIncomeCents,
    totalSpentCents,
    daysLeft,
    budgetMethod: setupRow?.budget_method ?? null,
    upcomingBillsCents:    upcomingBillsTotal,
    earmarkedMonthlyCents: earmarked.totalMonthlyCents,
    pyfAvailableCents,
    pyfSavingsTargetCents,
    pyfSpentCents,
  };
}
