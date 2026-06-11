/**
 * GET /api/zero-based/summary — the zero-based dashboard payload: income
 * progress, per-category budget vs actual, and the unmapped transactions
 * awaiting a category.
 *
 * AI mapping is LAZY and happens here: unmapped current-month spend is run
 * through Workers AI (capped + budget-guarded in
 * lib/budget-methods/zero-based/categorize.ts); confident matches are
 * persisted as source='ai' and the rest stay in `unmapped` for manual
 * review. `?map=0` skips the AI pass (used right after a manual assign).
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import {
  computeIncomeReceivedForUser,
  computeZeroBasedSpendForUsers,
  dbListZeroBasedCategories,
} from "@/lib/budget-methods/zero-based/setup";
import { mapUnmappedTransactions } from "@/lib/budget-methods/zero-based/categorize";
import type { ZeroBasedSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.zero-based.summary" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const setup = await dbGetBudgetSetup(env.DB_CORE, user.id);
    if (!setup || setup.budgetMethod !== "zero_based") {
      return notFound("No zero-based setup");
    }

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    const categories = await dbListZeroBasedCategories(env.DB_CORE, user.id);
    let spend = (await computeZeroBasedSpendForUsers([user.id], env, monthStart)).get(user.id)
      ?? { spentByCategory: new Map<string, number>(), unmapped: [], sourceByTxn: new Map() };

    // Lazy AI pass over whatever is still unmapped, then re-aggregate.
    const skipMapping = req.nextUrl.searchParams.get("map") === "0";
    if (!skipMapping && spend.unmapped.length > 0) {
      const written = await mapUnmappedTransactions(env, user.id, spend.unmapped).catch((err) => {
        log.error("ai_mapping_failed", { userId: user.id, err });
        return 0;
      });
      if (written > 0) {
        spend = (await computeZeroBasedSpendForUsers([user.id], env, monthStart)).get(user.id) ?? spend;
      }
    }

    const incomeReceivedCents = await computeIncomeReceivedForUser(user.id, env, monthStart);
    const incomeAssignedCents = categories.reduce((sum, c) => sum + c.monthlyBudgetCents, 0);

    const body: ZeroBasedSummaryResponse = {
      monthlyIncomeCents: setup.monthlyIncomeCents,
      incomeReceivedCents,
      incomeAssignedCents,
      categories: categories.map((c) => {
        const spent = spend.spentByCategory.get(c.id) ?? 0;
        return {
          id:             c.id,
          name:           c.name,
          group:          c.categoryGroup,
          budgetCents:    c.monthlyBudgetCents,
          spentCents:     spent,
          remainingCents: c.monthlyBudgetCents - spent,
        };
      }),
      unmapped: spend.unmapped.slice(0, 50),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
