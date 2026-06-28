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
import { captureException } from "@/lib/observability";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { getHouseholdReadScope } from "@/lib/household";
import {
  computeIncomeReceivedForUsers,
  computeZeroBasedSpendForUsers,
  mergeZeroBasedSpend,
  dbListZeroBasedCategories,
} from "@/lib/budget-methods/zero-based/setup";
import { mapUnmappedTransactions } from "@/lib/budget-methods/zero-based/categorize";
import { dbListActiveLinksWithTargetNames } from "@/lib/budget-methods/target-links";
import type { ZeroBasedSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.zero-based.summary" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): setup, categories, goal/debt links and the
    // bucket structure are the BUDGET OWNER's. SPEND + income, however, span the
    // whole household — both spouses' own-account transactions count toward the
    // shared buckets (each member's transactions are mapped into the owner's
    // buckets, stamped under that member). Solo users/owners resolve to a
    // single-member scope, so this is byte-identical to before for them.
    const [budgetOwnerId, scope] = await Promise.all([
      getBudgetOwnerId(env, user.id),
      getHouseholdReadScope(user.id, env),
    ]);

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    // Everything after the ids is independent — fan out in one round trip
    // instead of serialized awaits (this route backs the self-fetching
    // dashboard component, so its latency IS the dashboard's perceived
    // completion time). The no-setup 404 just wastes the others.
    const [setup, categories, spendMap, incomeReceivedCents, linkedTargets] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, budgetOwnerId),
      dbListZeroBasedCategories(env.DB_CORE, budgetOwnerId),
      computeZeroBasedSpendForUsers(scope.userIds, env, monthStart),
      computeIncomeReceivedForUsers(scope.userIds, env, monthStart),
      // Goal/debt links (migration 0099) — name-joined for the linked chip.
      dbListActiveLinksWithTargetNames(env.DB_CORE, budgetOwnerId, "zero_based"),
    ]);
    if (!setup || setup.budgetMethod !== "zero_based") {
      return notFound("No zero-based setup");
    }
    // Data-integrity check (Gap 7): a COMPLETED zero-based setup with no
    // categories means the setup row and its method tables disagree. The
    // dashboard shows its "finish your setup" card; this log is the signal
    // to investigate. An incomplete setup with no categories is normal.
    if (setup.completedAt && categories.length === 0) {
      captureException(new Error("zero-based setup complete but no categories"), {
        source: "api/zero-based/summary",
        userId: budgetOwnerId,
      });
    }

    // Lazy AI pass over each member's still-unmapped spend (mapped into the
    // OWNER's buckets, stamped under the member), then re-aggregate + merge.
    const skipMapping = req.nextUrl.searchParams.get("map") === "0";
    let finalSpendMap = spendMap;
    if (!skipMapping) {
      const writes = await Promise.all(
        [...spendMap.entries()].map(([uid, s]) =>
          s.unmapped.length === 0
            ? Promise.resolve(0)
            : mapUnmappedTransactions(env, budgetOwnerId, s.unmapped, uid).catch((err) => {
                log.error("ai_mapping_failed", { userId: user.id, writerId: uid, err });
                return 0;
              }),
        ),
      );
      if (writes.some((n) => n > 0)) {
        finalSpendMap = await computeZeroBasedSpendForUsers(scope.userIds, env, monthStart);
      }
    }
    const spend = mergeZeroBasedSpend([...finalSpendMap.values()]);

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
          sortOrder:      c.sortOrder,
          linkedTarget:   linkedTargets.get(c.id) ?? null,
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
