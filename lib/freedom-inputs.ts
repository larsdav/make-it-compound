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
 *   • monthlyWealthContribution = max(0, income − spend) + declared pre-tax
 *     contributions → the natural monthly surplus available to compound toward
 *     FI, plus any pre-paycheck saving (401k/HSA/match) the user declared.
 *     Income is NET (what lands in the bank), so pre-tax deferrals never show
 *     up in (income − spend); the declared figure adds them back. NULL/absent
 *     → behaves exactly as before. See [[lib/income]].
 *   • investableNetWorth = depository + investment balances only. Excludes
 *     primary-residence / 'other' assets (a home doesn't fund the 4% rule).
 *   • treatment override (debts.treatment) doesn't exist yet → debts auto-
 *     classify by type + APR.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { computeFreedom, type FreedomResult, type FreedomDebt, type DebtType } from "@/lib/freedom";
import { resolveMonthlyIncome, type ResolvedIncome } from "@/lib/income";
import { resolveDebtBalanceCents } from "@/lib/debts";
import {
  getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere,
} from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { loadHouseholdPretax } from "@/lib/savings/pretax";

export interface FreedomSnapshot {
  freedom:      FreedomResult;
  income:       ResolvedIncome;
  monthlySpendingCents: number;
  /** True when there isn't enough data to render the FI side meaningfully. */
  insufficientData: boolean;
}

async function trailingMonthlySpendCents(userId: string, env: CompoundEnv, months = 6): Promise<number> {
  const now = new Date();
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1)).toISOString().slice(0, 10);
  const windowEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);

  const transferIds = await getTransferCategoryIds(userId, env);
  const excl = transferExclusionClause(transferIds);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const row = await env.DB_LEDGER
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${excl.sql}`,
    )
    .bind(...sc.binds, windowStart, windowEnd, ...excl.binds)
    .first<{ total: number }>();

  return Math.round((row?.total ?? 0) / months);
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
                d.account_id, a.current_balance_cents AS account_balance_cents
         FROM debts d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE ${debtScope.sql.replace(/\buser_id\b/g, "d.user_id").replace(/\bhousehold_id\b/g, "d.household_id")}`,
      )
      .bind(...debtScope.binds)
      .all<{ id: string; type: string; balance_cents: number; apr_basis_points: number; min_payment_cents: number; account_id: string | null; account_balance_cents: number | null }>(),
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

  const [income, pretax] = await Promise.all([
    resolveMonthlyIncome(userId, env, householdDeclaredCents),
    loadHouseholdPretax(userId, env),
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
  }));

  const investableNetWorthCents = (accountRows.results ?? [])
    .filter((a) => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.bal, 0);

  // Surplus from visible cash flow, plus any pre-paycheck saving (401k + match
  // + HSA) the household declared — income is NET, so pre-tax deferrals never
  // appear in (income − spend) and must be added back. See [[lib/savings/pretax]].
  const monthlyWealthContributionCents =
    Math.max(0, income.monthlyIncomeCents - spendCents) + pretax.totalCents;

  const freedom = computeFreedom({
    debts,
    extraDebtPaymentCents:          0,
    monthlyIncomeCents:             income.monthlyIncomeCents,
    monthlySpendingCents:           spendCents,
    investableNetWorthCents,
    monthlyWealthContributionCents,
  });

  const insufficientData = income.monthlyIncomeCents <= 0 || spendCents <= 0;

  return { freedom, income, monthlySpendingCents: spendCents, insufficientData };
}
