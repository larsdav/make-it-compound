/**
 * Monthly income resolution.
 *
 * The declared `profiles.monthly_income_cents` is a static, hand-entered
 * number. For the FI/debt audience that's a problem: variable, multiple, and
 * commission incomes are the norm, and a stale declared figure makes the
 * savings rate and Years-to-FI ([[lib/freedom]]) wrong — exactly the error
 * this audience spots first.
 *
 * So we prefer a **transaction-derived trailing average** of take-home
 * deposits, falling back to the declared value, then to none. We report the
 * `source` so the UI can say "based on your last 3 months" and let the user
 * confirm or override.
 *
 * "Take-home" / net is what actually lands in the bank, so it's what we can
 * measure — and it's the same base [[lib/health-score]] uses
 * (`monthlyTakeHomeCents`). Savings rate is debated gross-vs-net; we use net
 * and document it rather than guess at gross.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export interface ResolvedIncome {
  monthlyIncomeCents: number;
  source:             "derived" | "declared" | "none";
  /** Months of transaction history averaged, when source === "derived". */
  trailingMonths?:    number;
}

/** Trailing window for the derived average. 3 months balances responsiveness
 *  against smoothing out a single lumpy paycheck/bonus. */
export const DERIVED_INCOME_MONTHS = 3;
/** Below this, a derived figure is treated as noise (refunds, not income). */
const DERIVED_FLOOR_CENTS = 1_00;

/**
 * Sum each household member's declared `profiles.monthly_income_cents`.
 *
 * The one home for the "household declared income" query the monthly report,
 * the FI snapshot, and the public share-summary page all need — a dual-income
 * couple's combined declared total, not half of it. (This is the static
 * fallback; the transaction-derived path is `getDerivedMonthlyIncomeCents`.)
 * Takes the member id list (e.g. `scope.userIds`) so cross-tenant batch callers
 * can reuse it without re-resolving scope.
 */
export async function sumHouseholdDeclaredIncomeCents(
  userIds: string[],
  env:     CompoundEnv,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const ph = userIds.map(() => "?").join(",");
  const row = await env.DB_CORE
    .prepare(
      `SELECT COALESCE(SUM(monthly_income_cents), 0) AS total
       FROM profiles WHERE id IN (${ph}) AND monthly_income_cents > 0`,
    )
    .bind(...userIds)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

/**
 * Pure selection between a derived trailing average and the declared value.
 * Prefer derived when it clears the noise floor; else declared; else none.
 */
export function pickMonthlyIncome(input: {
  derivedTrailingAvgCents: number | null;
  declaredCents:           number | null;
  trailingMonths?:         number;
}): ResolvedIncome {
  const { derivedTrailingAvgCents, declaredCents, trailingMonths } = input;

  const hasDerived  = derivedTrailingAvgCents !== null && derivedTrailingAvgCents >= DERIVED_FLOOR_CENTS;
  const hasDeclared = declaredCents !== null && declaredCents > 0;

  if (hasDerived && hasDeclared) {
    // Use whichever is higher: transaction-derived is more accurate when
    // income is variable, but declared acts as a floor so a month with
    // unusually low deposits doesn't make the FI projection disappear.
    return derivedTrailingAvgCents! >= declaredCents!
      ? { monthlyIncomeCents: derivedTrailingAvgCents!, source: "derived", trailingMonths }
      : { monthlyIncomeCents: declaredCents!, source: "declared" };
  }
  if (hasDerived) {
    return { monthlyIncomeCents: derivedTrailingAvgCents!, source: "derived", trailingMonths };
  }
  if (hasDeclared) {
    return { monthlyIncomeCents: declaredCents!, source: "declared" };
  }
  return { monthlyIncomeCents: 0, source: "none" };
}

/**
 * Sum of non-transfer income deposits over the last `months` *completed*
 * months, divided by `months` → average monthly take-home. Returns null when
 * there isn't enough history to be meaningful (no qualifying deposits).
 *
 * Mirrors the scope + transfer-exclusion approach in
 * [[lib/recurring]].computeRecurringIncome: deposits are `amount_cents < 0`;
 * transfer categories are excluded so a checking→checking move or a credit-
 * card payoff isn't counted as income.
 */
export async function getDerivedMonthlyIncomeCents(
  userId: string,
  env:    CompoundEnv,
  months: number = DERIVED_INCOME_MONTHS,
): Promise<number | null> {
  const now = new Date();
  // First day of the month `months` ago; exclude the in-progress month so a
  // half-finished month doesn't drag the average down.
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1))
    .toISOString().slice(0, 10);
  const windowEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString().slice(0, 10);

  const { cashflowExclusionClauseForUsers } = await import("@/lib/categories/system");
  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household income sum; keeps both members' cashback/transfer inflows from
  // reading as derived income.
  const excl = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc = householdScopeSql(scope, "user_id");

  // Ledger seam — household-scoped read via the primary user's store (one shard today).
  const ledger = ledgerForUser(userId, env);
  const row = await ledger
    .prepare(
      `SELECT COALESCE(SUM(-amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents < 0${excl.sql}`,
    )
    .bind(...sc.binds, windowStart, windowEnd, ...excl.binds)
    .first<{ total: number }>();

  const total = row?.total ?? 0;
  if (total <= 0) return null;
  return Math.round(total / months);
}

/**
 * Convenience: resolve the income the app should use, preferring derived.
 * Reads the declared value the caller already has on the profile.
 */
export async function resolveMonthlyIncome(
  userId:        string,
  env:           CompoundEnv,
  declaredCents: number | null,
  months:        number = DERIVED_INCOME_MONTHS,
): Promise<ResolvedIncome> {
  const derived = await getDerivedMonthlyIncomeCents(userId, env, months);
  return pickMonthlyIncome({ derivedTrailingAvgCents: derived, declaredCents, trailingMonths: months });
}
