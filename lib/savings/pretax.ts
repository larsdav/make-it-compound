/**
 * Pre-tax paycheck buckets — the data the savings rate + FI engine need to
 * count money saved BEFORE it lands in the bank (401k / employer match / HSA).
 *
 * Take-home income is NET ([[lib/income]]), so these deferrals never appear as
 * transactions. They're declared per-profile (migration 0065) and summed
 * HOUSEHOLD-WIDE here so a dual-income couple's rate isn't undercounted — the
 * same scope the derived income + savings rate already use ([[lib/household]]).
 *
 * The FIRE-standard rate drops taxes from both sides, so the ONLY pre-tax data
 * we ever need is the savings buckets:
 *     rate = saved / (net take-home + pretax savings)
 * No tax engine. See [[lib/savings-rate]].
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

/** All monthly cents. The three buckets that make up `total`. */
export interface PretaxComponents {
  /** Employee 401(k)/403(b)/TSP elective deferral. */
  four01kCents: number;
  /** Employer match / contribution — the "free money". */
  matchCents: number;
  /** HSA contributions via payroll (employee + employer). */
  hsaCents: number;
}

export interface PretaxSnapshot extends PretaxComponents {
  /** four01k + match + hsa — the amount added back into income + savings. */
  totalCents: number;
  /** Declared true monthly gross, summed household-wide. 0 when unset. */
  grossIncomeCents: number;
  /** Declared monthly TAKE-HOME (`monthly_income_cents`), summed household-wide.
   *  0 when unset. The savings-rate card uses this as the take-home basis (as a
   *  floor over measured deposits) so its take-home + tax residual stay consistent
   *  with the declared gross AND with the dashboard health score, which already
   *  keys off this same column. See [[lib/savings-rate]].grossSavingsBreakdown. */
  declaredTakeHomeCents: number;
  /** True once any member has declared any pre-tax bucket. */
  hasData: boolean;
}

export function sumPretax(c: PretaxComponents): number {
  return c.four01kCents + c.matchCents + c.hsaCents;
}

interface PretaxRow {
  pretax_401k_cents: number | null;
  pretax_match_cents: number | null;
  pretax_hsa_cents: number | null;
  gross_income_cents: number | null;
  monthly_income_cents: number | null;
}

/**
 * Load and sum the household's pre-tax buckets. Returns all-zero / hasData=false
 * when nobody has declared anything, so callers can no-op cleanly.
 */
export async function loadHouseholdPretax(userId: string, env: CompoundEnv): Promise<PretaxSnapshot> {
  const scope = await getHouseholdReadScope(userId, env);
  const ids = scope.userIds;
  if (ids.length === 0) {
    return { four01kCents: 0, matchCents: 0, hsaCents: 0, totalCents: 0, grossIncomeCents: 0, declaredTakeHomeCents: 0, hasData: false };
  }

  const sc = householdScopeSql(scope, "id");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents, monthly_income_cents
       FROM profiles WHERE ${sc.whereClause}`,
    )
    .bind(...sc.binds)
    .all<PretaxRow>();

  let four01kCents = 0, matchCents = 0, hsaCents = 0, grossIncomeCents = 0, declaredTakeHomeCents = 0, hasData = false;
  for (const r of results ?? []) {
    if (r.pretax_401k_cents != null) { four01kCents += Math.max(0, r.pretax_401k_cents); hasData = true; }
    if (r.pretax_match_cents != null) { matchCents += Math.max(0, r.pretax_match_cents); hasData = true; }
    if (r.pretax_hsa_cents != null) { hsaCents += Math.max(0, r.pretax_hsa_cents); hasData = true; }
    if (r.gross_income_cents != null) { grossIncomeCents += Math.max(0, r.gross_income_cents); }
    if (r.monthly_income_cents != null) { declaredTakeHomeCents += Math.max(0, r.monthly_income_cents); }
  }

  return {
    four01kCents,
    matchCents,
    hsaCents,
    totalCents: four01kCents + matchCents + hsaCents,
    grossIncomeCents,
    declaredTakeHomeCents,
    hasData,
  };
}
