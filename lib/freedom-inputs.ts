/**
 * Gather the current-state inputs for [[lib/freedom]].computeFreedom and run it.
 *
 * Server-side only (touches D1). Pulls live debts, investable assets, resolved
 * income, and a trailing-6-month spend figure — the same transfer-excluded,
 * 6-month window the gross savings rate blends over ([[lib/savings/rate]]), so
 * the FI spend base and the derived monthly surplus can't diverge from the
 * savings rate shown on the same card — then hands them to the pure engine.
 *
 * Deliberate v1 choices (documented so the UI can caveat them):
 *   • extraDebtPaymentCents = 0 → the debt-free date shown is the minimum-
 *     payment trajectory. A future "what if I add $X/mo" slider feeds this.
 *   • monthlyWealthContribution = `grossSavingsBreakdown.totalSavedCents` from
 *     [[lib/savings/rate]] → post-tax cash surplus + earmarked saving/investing
 *     transfers + declared pre-tax (401k/match/HSA), monthly-averaged. Sourced
 *     from the SAME breakdown as the savings-rate badge so the FI date and the
 *     rate can't contradict (a 21% saver previously showed a 45-yr FI date
 *     because the old `max(0, income − spend) + pretax` dropped earmarked
 *     transfers — they wash out of income−spend). See [[lib/savings/rate]].
 *   • monthlySpending (the FI-number base) excludes user-flagged one-offs
 *     (`excluded_from_rate`), same as the savings rate — a one-off emergency
 *     must not define 25× recurring spend.
 *   • investableNetWorth = depository + investment balances only. Excludes
 *     primary-residence / 'other' assets (a home doesn't fund the 4% rule).
 *   • treatment override (debts.treatment, migration 0074) wins when set to
 *     'payoff'/'strategic'; NULL/'auto' → debts auto-classify by type + APR.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { computeFreedom, type FreedomResult, type FreedomDebt, type DebtType, type FreedomInput } from "@/lib/freedom";
import { resolveMonthlyIncome, type ResolvedIncome } from "@/lib/income";
import { resolveDebtBalanceCents } from "@/lib/debts";
import {
  getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere,
} from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { resolveGrossSavings } from "@/lib/savings/rate";

/** The exact, serializable inputs the snapshot was computed from, so the client
 *  can re-run `computeFreedom` live (e.g. the "what if I pay $X/mo extra" slider)
 *  without a round-trip. `extraDebtPaymentCents` is the baseline (0). */
export type FreedomRecomputeInput = Omit<FreedomInput, "today">;

export interface FreedomSnapshot {
  freedom:      FreedomResult;
  income:       ResolvedIncome;
  monthlySpendingCents: number;
  /** Gross (true) savings rate, whole percent or null — the badge value. Carried
   *  here (not re-resolved by the page) so the rate shown next to the FI date is
   *  literally the same breakdown the FI contribution was sourced from. */
  savingsRatePct: number | null;
  /** True when there isn't enough data to render the FI side meaningfully. */
  insufficientData: boolean;
  /** Raw inputs for client-side what-if recomputation. See above. */
  recompute:    FreedomRecomputeInput;
}

/** `'YYYY-MM'` → comparable integer month ordinal (year*12 + monthIdx). */
function monthIndex(ym: string): number {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return y * 12 + (m - 1);
}

/**
 * Average monthly spend over the trailing window, dividing by the number of
 * **complete** months of history actually present — NOT a hardcoded window
 * length.
 *
 * The old code divided the window total by a constant `months` (6). For a user
 * whose history started mid-window — e.g. a Plaid connection 3 months ago — that
 * spread ~3 months of real spend across 6, halving the spend base and so halving
 * the derived FI number (25× annual). It also folded the partial first month
 * (data starting on, say, the 20th) into the average as if it were a full month,
 * dragging it further down.
 *
 * Rules:
 *   • A month is "complete" only if the user's history covers its full span.
 *     The first month of history is partial unless its earliest transaction
 *     lands on the 1st — so the first FULL month is the next one.
 *   • Divide the sum of complete in-window months by the count of complete
 *     in-window months. Months with $0 spend still count in the denominator
 *     (you genuinely spent nothing), so a quiet month correctly lowers the avg.
 *   • Fallback: when there isn't even one complete month in the window yet
 *     (brand-new connection), spread whatever in-window spend exists over the
 *     months it spans (min 1) rather than over the full window length.
 *
 * Pure + exported for unit testing. `windowStart`/`windowEnd` are first-of-month
 * `'YYYY-MM-DD'` (windowEnd exclusive); `firstTxnDate` is the user/household's
 * earliest transaction date, or null when there's no history.
 */
export function averageMonthlySpendCents(
  perMonth:     { month: string; spendCents: number }[],
  firstTxnDate: string | null,
  windowStart:  string,
  windowEnd:    string,
): number {
  const startIdx = monthIndex(windowStart.slice(0, 7));
  const endIdx   = monthIndex(windowEnd.slice(0, 7)); // exclusive
  if (endIdx <= startIdx) return 0;

  // First fully-covered month of history, clamped into the window.
  let firstFullIdx = startIdx;
  if (firstTxnDate) {
    const ftMonthIdx = monthIndex(firstTxnDate.slice(0, 7));
    const ftDay      = Number(firstTxnDate.slice(8, 10));
    const firstFullOfHistory = ftDay === 1 ? ftMonthIdx : ftMonthIdx + 1;
    firstFullIdx = Math.max(startIdx, firstFullOfHistory);
  }

  const spendByIdx = new Map<number, number>();
  for (const r of perMonth) spendByIdx.set(monthIndex(r.month), r.spendCents);

  const completeCount = endIdx - firstFullIdx;
  if (completeCount >= 1) {
    let sum = 0;
    for (let i = firstFullIdx; i < endIdx; i++) sum += spendByIdx.get(i) ?? 0;
    return Math.round(sum / completeCount);
  }

  // <1 complete month of history in-window: spread over the populated span.
  let total = 0;
  let firstPopulated = Infinity;
  for (const r of perMonth) {
    const idx = monthIndex(r.month);
    if (idx >= startIdx && idx < endIdx) {
      total += r.spendCents;
      firstPopulated = Math.min(firstPopulated, idx);
    }
  }
  if (!Number.isFinite(firstPopulated)) return 0;
  return Math.round(total / Math.max(1, endIdx - firstPopulated));
}

async function trailingMonthlySpendCents(userId: string, env: CompoundEnv, months = 6): Promise<number> {
  const now = new Date();
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1)).toISOString().slice(0, 10);
  const windowEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);

  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped spend sum below.
  const excl = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc = householdScopeSql(scope, "user_id");

  // Per-month spend across the window + the household's earliest transaction
  // date (to know which months are complete). One round-trip each, in parallel.
  const [perMonthRes, firstRow] = await Promise.all([
    ledgerForUser(userId, env)
      .prepare(
        // `excluded_from_rate = 0` drops user-flagged one-offs (an emergency car
        // repair, an annual premium) so a true one-off doesn't define the
        // recurring spend baseline — which both shrinks the FI surplus AND
        // inflates the FI number (25x annual). Same filter the savings rate uses
        // ([[lib/savings/rate]]); keeping them aligned is what lets the FI
        // contribution be sourced from the same gross-savings breakdown.
        `SELECT substr(date, 1, 7) AS month, COALESCE(SUM(amount_cents), 0) AS spend_cents
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0 AND excluded_from_rate = 0${excl.sql}
         GROUP BY month`,
      )
      .bind(...sc.binds, windowStart, windowEnd, ...excl.binds)
      .all<{ month: string; spend_cents: number }>(),
    ledgerForUser(userId, env)
      .prepare(`SELECT MIN(date) AS first_date FROM transactions WHERE ${sc.whereClause}`)
      .bind(...sc.binds)
      .first<{ first_date: string | null }>(),
  ]);

  const perMonth = (perMonthRes.results ?? []).map((r) => ({ month: r.month, spendCents: r.spend_cents }));
  return averageMonthlySpendCents(perMonth, firstRow?.first_date ?? null, windowStart, windowEnd);
}

export async function getFreedomSnapshot(userId: string, env: CompoundEnv): Promise<FreedomSnapshot> {
  const { householdId } = await getHouseholdKey(userId, env);
  const debtScope = sharedResourceWhere(householdId, userId);
  const scope = await getHouseholdReadScope(userId, env);
  const userScope = householdScopeSql(scope, "user_id");

  // Sum declared income across all household members so a dual-income couple's
  // fallback isn't half the picture. The derived (transaction-based) path in
  // resolveMonthlyIncome is already household-scoped; this closes the gap for
  // the declared fallback when there isn't enough transaction history yet.
  const householdIncomePlaceholders = scope.userIds.map(() => "?").join(", ");

  const [declaredIncomeRow, debtRows, accountRows, spendCents] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT COALESCE(SUM(monthly_income_cents), 0) AS total
         FROM profiles
         WHERE id IN (${householdIncomePlaceholders}) AND monthly_income_cents > 0`,
      )
      .bind(...scope.userIds)
      .first<{ total: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT d.id, d.type, d.balance_cents, d.apr_basis_points, d.min_payment_cents,
                d.treatment, d.account_id, a.current_balance_cents AS account_balance_cents
         FROM debts d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE ${debtScope.sql.replace(/\buser_id\b/g, "d.user_id").replace(/\bhousehold_id\b/g, "d.household_id")}`,
      )
      .bind(...debtScope.binds)
      .all<{ id: string; type: string; balance_cents: number; apr_basis_points: number; min_payment_cents: number; treatment: string | null; account_id: string | null; account_balance_cents: number | null }>(),
    env.DB_CORE
      .prepare(
        `SELECT type, COALESCE(current_balance_cents, 0) AS bal FROM accounts
         WHERE ${userScope.whereClause}
           AND (plaid_item_id IS NULL OR plaid_item_id NOT IN (
             SELECT id FROM plaid_items WHERE ${userScope.whereClause} AND status = 'disconnected'))`,
      )
      .bind(...userScope.binds, ...userScope.binds)
      .all<{ type: string; bal: number }>(),
    trailingMonthlySpendCents(userId, env),
  ]);

  const householdDeclaredCents = (declaredIncomeRow?.total ?? 0) > 0
    ? (declaredIncomeRow?.total ?? 0)
    : null;

  const [income, gross] = await Promise.all([
    resolveMonthlyIncome(userId, env, householdDeclaredCents),
    resolveGrossSavings(userId, env),
  ]);

  const debts: FreedomDebt[] = (debtRows.results ?? []).map((d) => ({
    id:              d.id,
    type:            d.type as DebtType,
    balanceCents:    resolveDebtBalanceCents({
      accountId:           d.account_id,
      accountBalanceCents: d.account_balance_cents,
      balanceCents:        d.balance_cents,
    }),
    aprBps:          d.apr_basis_points,
    minPaymentCents: d.min_payment_cents,
    treatment:       (d.treatment ?? undefined) as FreedomDebt["treatment"],
  }));

  // Deliberately NOT isAssetAccount: property/vehicle subtypes count toward
  // net worth, but FI math needs return-generating, withdrawable balances —
  // you can't draw 4% from a house you live in.
  // Clamp each balance to 0 — an overdrawn checking account returns a negative
  // current_balance_cents from Plaid, which would make investable net worth
  // negative and break the logarithm in years-to-FI.
  const investableNetWorthCents = (accountRows.results ?? [])
    .filter((a) => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + Math.max(0, a.bal), 0);

  // The monthly money flowing toward net worth — sourced from the SAME gross-
  // savings breakdown that powers the savings-rate badge ([[lib/savings/rate]]),
  // so the two can't contradict each other (a 21% saver showing a 45-yr FI date
  // was the bug). `totalSavedCents` = post-tax cash surplus + earmarked saving/
  // investing transfers + pre-tax (401k/match/HSA), monthly-averaged. The earlier
  // `max(0, income − spend) + pretax` saw ONLY pre-tax + leftover cash, dropping
  // deliberate saving/investing transfers entirely (they wash out of income−spend
  // because transfers are excluded from both), which understated the contribution
  // and stretched the FI date by ~15 years for transfer-based savers.
  const monthlyWealthContributionCents = gross.breakdown.totalSavedCents;

  const recompute: FreedomRecomputeInput = {
    debts,
    extraDebtPaymentCents:          0,
    monthlyIncomeCents:             income.monthlyIncomeCents,
    monthlySpendingCents:           spendCents,
    investableNetWorthCents,
    monthlyWealthContributionCents,
  };
  const freedom = computeFreedom(recompute);

  // A user with investable net worth already at or above their FI number is
  // already financially independent — show the result even if their spend
  // history is zero (they may be retired with no tracked spending).
  const fiNumberCents = freedom.financialIndependence?.fiNumberCents ?? Infinity;
  const alreadyFi = investableNetWorthCents >= fiNumberCents;
  const insufficientData = !alreadyFi && (income.monthlyIncomeCents <= 0 || spendCents <= 0);

  return {
    freedom,
    income,
    monthlySpendingCents: spendCents,
    savingsRatePct: gross.breakdown.grossRatePct,
    insufficientData,
    recompute,
  };
}
