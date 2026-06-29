/**
 * GET /api/onboarding/daytoday-average — Plan Ahead setup, screen 3.
 *
 * Average day-to-day (non-recurring) spend over the last 3 FULL calendar
 * months: cash-flow spend (transfer/reward-excluded, same clause as every
 * other aggregate) minus transactions whose merchant matches one of the
 * user's saved fixed_bills. Months with no data still count toward the
 * 3-month divisor only when the user has any history in the window — a
 * brand-new user just gets zeros and the UI handles the empty state.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { dbListFixedBills } from "@/lib/budget-methods/setup";
import type { DaytodayAverageResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.onboarding.daytoday-average" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();

    // Window: the 3 full calendar months before the current one (UTC).
    const now = new Date();
    const months: string[] = [];
    for (let i = 3; i >= 1; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }
    const windowStart = `${months[0]}-01`;
    const windowEnd   = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    // Household-scoped: the Plan Ahead day-to-day budget covers BOTH spouses'
    // variable spend, so the reference average sums the household, not just the
    // setup user. (Fixed bills stay the caller's — only the budget owner runs
    // Plan Ahead setup, and they define the household's fixed costs.)
    const scope = await getHouseholdReadScope(user.id, env);
    const [fixedBills, excludedCatIds] = await Promise.all([
      dbListFixedBills(env.DB_CORE, user.id),
      getCashflowExcludedCategoryIdsForUsers(scope.userIds, env),
    ]);
    const fixedMerchants = new Set(
      fixedBills.map((b) => normalizeMerchant(b.merchantName)).filter(Boolean),
    );
    const cashExcl = transferExclusionClause(excludedCatIds);
    const sc = householdScopeSql(scope, "user_id");

    const { results } = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT strftime('%Y-%m', date) AS month,
                COALESCE(merchant_name, name) AS merchant,
                COALESCE(SUM(amount_cents),0) AS spent
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${cashExcl.sql}
         GROUP BY strftime('%Y-%m', date), COALESCE(merchant_name, name)`,
      )
      .bind(...sc.binds, windowStart, windowEnd, ...cashExcl.binds)
      .all<{ month: string; merchant: string | null; spent: number }>();

    const byMonth = new Map<string, number>(months.map((m) => [m, 0]));
    for (const r of results ?? []) {
      if (!byMonth.has(r.month)) continue;
      if (fixedMerchants.has(normalizeMerchant(r.merchant))) continue;
      byMonth.set(r.month, (byMonth.get(r.month) ?? 0) + r.spent);
    }

    const monthBreakdown = months.map((m) => ({ month: m, spentCents: byMonth.get(m) ?? 0 }));
    const total = monthBreakdown.reduce((sum, m) => sum + m.spentCents, 0);
    const body: DaytodayAverageResponse = {
      averageCents:   Math.round(total / months.length),
      monthBreakdown,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("average_failed", { userId: user.id, err });
    return serverError();
  }
}
