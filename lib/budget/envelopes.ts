/**
 * Budget envelope read — the single implementation behind GET /api/budget
 * (consumer) and GET /api/coach/clients/[clientId]/budget (coach read-only
 * mirror). One user's budget rows for a month with the SAME envelope math as
 * the web budget page and lib/budget/threshold-alerts.ts:
 *
 *   • spentCents: transfer- and one-off-excluded, refunds netted, floored at
 *     0, income categories always 0.
 *   • previousMonthSpentCents: identical math over the prior month's window
 *     (drives the mobile month-over-month trend chip).
 *   • Household-scoped through the subject user's household, so a coach
 *     viewing a client sees exactly what the client sees.
 */

import { getEnvAsync } from "@/lib/cf-context";
import {
  getHouseholdKey,
  getHouseholdReadScope,
  householdScopeSql,
  sharedResourceWhere,
} from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { getCategoriesForScope } from "@/lib/categories-cache";
import type { BudgetsResponse } from "@/schemas/api/responses";

interface BudgetRow {
  id:             string;
  category_id:    string;
  month:          string;
  amount_cents:   number;
  rollover:       number;
  rollover_cents: number | null;
}

function monthWindow(monthStart: string): { start: string; end: string } {
  const [yearStr, monthStr] = monthStart.split("-") as [string, string];
  const lastDay = new Date(Number(yearStr), Number(monthStr), 0).getDate();
  return { start: monthStart, end: `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}` };
}

function previousMonthStart(monthStart: string): string {
  const [yearStr, monthStr] = monthStart.split("-") as [string, string];
  const d = new Date(Number(yearStr), Number(monthStr) - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

/** Net spend per category over a window — refunds (negative rows) reduce the
 *  total; income categories never count. */
function netSpendByCategory(
  rows: Array<{ category_id: string | null; amount_cents: number }>,
  incomeCategoryIds: ReadonlySet<string>,
): Map<string, number> {
  const byCat = new Map<string, number>();
  for (const row of rows) {
    if (!row.category_id) continue;
    if (incomeCategoryIds.has(row.category_id)) continue;
    byCat.set(row.category_id, (byCat.get(row.category_id) ?? 0) + row.amount_cents);
  }
  return byCat;
}

/** `monthStart` must be a validated YYYY-MM-01 string. */
export async function getBudgetEnvelopes(
  userId: string,
  monthStart: string,
): Promise<BudgetsResponse> {
  const env = await getEnvAsync();

  const [{ householdId }, readScope] = await Promise.all([
    getHouseholdKey(userId, env),
    getHouseholdReadScope(userId, env),
  ]);
  const scope = sharedResourceWhere(householdId, userId);

  const current = monthWindow(monthStart);
  const previous = monthWindow(previousMonthStart(monthStart));

  // Household-scoped exclusion: the spend sum below spans every member
  // (tSc = user_id IN (...)), so the transfer/reward exclusion must span the
  // whole household too — a viewer-only list lets the OTHER member's
  // credit-card payments and transfers read as this member's category spend
  // (the 2026-06-28 household budget-spend bug; mirrors the dashboard fix and
  // the web budget page).
  const transferIds = await getCashflowExcludedCategoryIdsForUsers(readScope.userIds, env);
  const tSc = householdScopeSql(readScope, "user_id");
  const xSc = budgetSpendExclusionClause(transferIds);
  const ledger = ledgerForUser(userId, env);

  const spendSql = `SELECT category_id, amount_cents FROM transactions
       WHERE ${tSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`;

  const [res, spendRes, prevSpendRes, categories] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, category_id, month, amount_cents, rollover, rollover_cents
         FROM budgets WHERE ${scope.sql} AND month = ?`,
      )
      .bind(...scope.binds, monthStart)
      .all<BudgetRow>(),
    ledger
      .prepare(spendSql)
      .bind(...tSc.binds, current.start, current.end, ...xSc.binds)
      .all<{ category_id: string | null; amount_cents: number }>(),
    ledger
      .prepare(spendSql)
      .bind(...tSc.binds, previous.start, previous.end, ...xSc.binds)
      .all<{ category_id: string | null; amount_cents: number }>(),
    getCategoriesForScope(readScope.userIds, env),
  ]);

  const incomeIds = new Set(categories.filter((c) => c.is_income).map((c) => c.id));
  const spendByCat = netSpendByCategory(spendRes.results ?? [], incomeIds);
  const prevSpendByCat = netSpendByCategory(prevSpendRes.results ?? [], incomeIds);

  return {
    month: monthStart,
    budgets: (res.results ?? []).map((r) => ({
      id:            r.id,
      categoryId:    r.category_id,
      month:         r.month,
      amountCents:   r.amount_cents,
      rollover:      r.rollover === 1,
      rolloverCents: r.rollover_cents ?? 0,
      spentCents:    Math.max(spendByCat.get(r.category_id) ?? 0, 0),
      previousMonthSpentCents: Math.max(prevSpendByCat.get(r.category_id) ?? 0, 0),
    })),
  };
}
