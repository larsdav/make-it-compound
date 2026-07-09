/**
 * "Compound Wrapped" — annual year-in-review aggregation (growth plan WS-14).
 *
 * Household-scoped like the monthly report (same scope + canonical
 * transfer/reward exclusion helpers, same ledger seam — see
 * lib/reports/monthly.ts for the provenance of each pattern), computed over
 * one calendar year. Read-time only: nothing is persisted; the /app/wrapped
 * page, GET /api/wrapped, the share-card image, and the late-December cron's
 * activity gate all call this (the cron only needs `monthsActive`).
 *
 * Copy surfaces treat every stat as optional — a member with three months of
 * history gets a three-month story, not a sheet of zeros (the cron skips
 * anyone under MIN_WRAPPED_MONTHS entirely).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql, sharedResourceWhere, getHouseholdKey } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { ledgerForUser } from "@/lib/db/ledger";

/** Minimum distinct active months before Wrapped is worth showing/pushing. */
export const MIN_WRAPPED_MONTHS = 3;

export interface AnnualWrapped {
  year: number;
  monthsActive: number;
  transactionCount: number;
  totalSpentCents: number;
  /** Ledger inflows for the year (transfers/rewards excluded). */
  totalIncomeCents: number;
  /** (income − spend) / income, clamped 0–100. Null when income ≤ 0. */
  savingsRatePct: number | null;
  topCategory: { name: string; cents: number } | null;
  debtPaidCents: number;
  goalsCompletedCount: number;
  netWorthStartCents: number | null;
  netWorthEndCents: number | null;
  netWorthDeltaCents: number | null;
  /** Win-of-the-Week emails actually earned this year. */
  winsCelebrated: number;
}

/** Calendar-year window as ledger `date` bounds (pure — tested). */
export function wrappedWindow(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
}

/** The year Wrapped surfaces show right now (pure — tested): the PREVIOUS
 *  year through January (your "2026 Wrapped" shouldn't vanish at midnight on
 *  New Year's), the current year otherwise. Shared by /app/wrapped, the
 *  share-link routes, and the mobile mirror's defaults. */
export function currentWrappedYear(now: Date = new Date()): number {
  return now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
}

/** Savings rate from yearly totals (pure — tested). Null when income ≤ 0;
 *  clamped to 0..100 so an over-spent year reads 0%, never negative. */
export function deriveSavingsRatePct(incomeCents: number, spentCents: number): number | null {
  if (incomeCents <= 0) return null;
  const pct = ((incomeCents - spentCents) / incomeCents) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export async function computeAnnualWrapped(
  env: CompoundEnv,
  userId: string,
  year: number,
): Promise<AnnualWrapped> {
  const { from, to } = wrappedWindow(year);

  const scope  = await getHouseholdReadScope(userId, env);
  const txnSc  = householdScopeSql(scope, "user_id");
  const xSc    = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const ledger = ledgerForUser(userId, env);
  const { householdId } = await getHouseholdKey(userId, env);
  const goalScope = sharedResourceWhere(householdId, userId);

  const [totalsRow, topCatRow] = await Promise.all([
    ledger
      .prepare(
        `SELECT
           COUNT(*) AS txn_count,
           COUNT(DISTINCT substr(date, 1, 7)) AS months_active,
           COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS spent,
           COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date < ?${xSc.sql}`,
      )
      .bind(...txnSc.binds, from, to, ...xSc.binds)
      .first<{ txn_count: number; months_active: number; spent: number; income: number }>(),
    ledger
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS spent
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
           AND category_id IS NOT NULL
         GROUP BY category_id ORDER BY spent DESC LIMIT 1`,
      )
      .bind(...txnSc.binds, from, to, ...xSc.binds)
      .first<{ category_id: string; spent: number }>(),
  ]);

  let topCategory: AnnualWrapped["topCategory"] = null;
  if (topCatRow?.category_id) {
    const cat = await env.DB_CORE
      .prepare(`SELECT name FROM categories WHERE id = ? LIMIT 1`)
      .bind(topCatRow.category_id)
      .first<{ name: string }>();
    if (cat) topCategory = { name: cat.name, cents: topCatRow.spent };
  }

  const debtSc = householdScopeSql(scope, "user_id");
  const [debtRow, goalsRow, nwFirst, nwLast, winsRow] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM debt_payments
         WHERE ${debtSc.whereClause} AND amount_cents > 0 AND paid_at >= ? AND paid_at < ?`,
      )
      .bind(...debtSc.binds, from, to)
      .first<{ paid: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT COUNT(*) AS cnt FROM goals
         WHERE ${goalScope.sql} AND status = 'completed'
           AND updated_at >= ? AND updated_at < ?`,
      )
      .bind(...goalScope.binds, from, to)
      .first<{ cnt: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT net_worth_cents FROM net_worth_snapshots
         WHERE user_id = ? AND month >= ? AND month < ? ORDER BY month ASC LIMIT 1`,
      )
      .bind(userId, from, to)
      .first<{ net_worth_cents: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT net_worth_cents FROM net_worth_snapshots
         WHERE user_id = ? AND month >= ? AND month < ? ORDER BY month DESC LIMIT 1`,
      )
      .bind(userId, from, to)
      .first<{ net_worth_cents: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_log
         WHERE user_id = ? AND notification_type = 'win_of_week'
           AND sent_at >= ? AND sent_at < ?`,
      )
      .bind(userId, from, to)
      .first<{ cnt: number }>(),
  ]);

  const spent  = totalsRow?.spent ?? 0;
  const income = totalsRow?.income ?? 0;
  const nwStart = nwFirst?.net_worth_cents ?? null;
  const nwEnd   = nwLast?.net_worth_cents ?? null;

  return {
    year,
    monthsActive:        totalsRow?.months_active ?? 0,
    transactionCount:    totalsRow?.txn_count ?? 0,
    totalSpentCents:     spent,
    totalIncomeCents:    income,
    savingsRatePct:      deriveSavingsRatePct(income, spent),
    topCategory,
    debtPaidCents:       debtRow?.paid ?? 0,
    goalsCompletedCount: goalsRow?.cnt ?? 0,
    netWorthStartCents:  nwStart,
    netWorthEndCents:    nwEnd,
    netWorthDeltaCents:  nwStart !== null && nwEnd !== null ? nwEnd - nwStart : null,
    winsCelebrated:      winsRow?.cnt ?? 0,
  };
}
