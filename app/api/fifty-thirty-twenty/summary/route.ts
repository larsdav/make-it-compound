/**
 * GET /api/fifty-thirty-twenty/summary — the 50/30/20 dashboard payload:
 * per-bucket target vs actual (targets DERIVED from income × stored pct at
 * read time — never persisted) and the recent current-month transactions
 * with their bucket assignment.
 *
 * AI mapping is LAZY and happens here: unmapped current-month spend is run
 * through Workers AI (capped + budget-guarded in
 * lib/budget-methods/fifty-thirty-twenty/categorize.ts); confident matches
 * are persisted as source='ai' and the rest stay bucket-less for manual
 * review. `?map=0` skips the AI pass (used right after a manual assign).
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { getHouseholdReadScope } from "@/lib/household";
import { fiftyThirtyTwentyTargetCents, FIFTY_THIRTY_TWENTY_BUCKETS } from "@/lib/budget-methods/types";
import { computeFiftyThirtyTwentySpendForUsers, mergeFiftyThirtyTwentySpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { mapUnmappedToBuckets } from "@/lib/budget-methods/fifty-thirty-twenty/categorize";
import type { FiftyThirtyTwentySummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.fifty-thirty-twenty.summary" });

const MAX_TRANSACTIONS = 25;

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): setup/targets are the BUDGET OWNER's, but
    // SPEND spans the whole household — both spouses' own-account transactions
    // count toward the shared buckets. Solo users/owners resolve to a
    // single-member scope (byte-identical to before).
    const [budgetOwnerId, scope] = await Promise.all([
      getBudgetOwnerId(env, user.id),
      getHouseholdReadScope(user.id, env),
    ]);

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    // Setup row + spend aggregation are independent — fan out together; the
    // no-setup 404 just wastes the spend read.
    const [setup, spendMap] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, budgetOwnerId),
      computeFiftyThirtyTwentySpendForUsers(scope.userIds, env, monthStart),
    ]);
    if (!setup || setup.budgetMethod !== "fifty_thirty_twenty") {
      return notFound("No 50/30/20 setup");
    }

    // Lazy AI pass over each member's still-unmapped spend (into the OWNER's
    // buckets, stamped under the member), then re-aggregate + merge.
    const skipMapping = req.nextUrl.searchParams.get("map") === "0";
    let finalSpendMap = spendMap;
    if (!skipMapping) {
      const writes = await Promise.all(
        [...spendMap.entries()].map(([uid, s]) =>
          s.unmapped.length === 0
            ? Promise.resolve(0)
            : mapUnmappedToBuckets(env, budgetOwnerId, s.unmapped, uid).catch((err) => {
                log.error("ai_mapping_failed", { userId: user.id, writerId: uid, err });
                return 0;
              }),
        ),
      );
      if (writes.some((n) => n > 0)) {
        finalSpendMap = await computeFiftyThirtyTwentySpendForUsers(scope.userIds, env, monthStart);
      }
    }
    const spend = mergeFiftyThirtyTwentySpend([...finalSpendMap.values()]);

    const income = setup.monthlyIncomeCents;
    const md = setup.fiftyThirtyTwentyData;
    const targetPctByBucket = {
      needs:   md.needs_target_pct,
      wants:   md.wants_target_pct,
      savings: md.savings_target_pct,
    } as const;

    const body: FiftyThirtyTwentySummaryResponse = {
      monthlyIncomeCents: income,
      totalSpentCents:
        spend.spentByBucket.needs + spend.spentByBucket.wants + spend.spentByBucket.savings,
      buckets: FIFTY_THIRTY_TWENTY_BUCKETS.map((bucket) => {
        const actualCents = spend.spentByBucket[bucket];
        return {
          bucket,
          targetPct:   targetPctByBucket[bucket],
          targetCents: fiftyThirtyTwentyTargetCents(income, targetPctByBucket[bucket]),
          actualCents,
          actualPct: income !== null && income > 0
            ? Math.round((actualCents / income) * 100)
            : null,
        };
      }),
      transactions: spend.transactions.slice(0, MAX_TRANSACTIONS).map((t) => ({
        id:          t.id,
        merchant:    t.merchant,
        amountCents: t.amountCents,
        date:        t.date,
        bucket:      t.bucket,
        source:      t.source,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
