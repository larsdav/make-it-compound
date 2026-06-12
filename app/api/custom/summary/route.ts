/**
 * GET /api/custom/summary — the custom-method dashboard payload: per-bucket
 * effective target vs actual (buckets from the client's SNAPSHOT, colors from
 * the live template — the one cascading field) and the recent current-month
 * transactions with their bucket assignment.
 *
 * AI mapping is LAZY and happens here: unmapped current-month spend is run
 * through Workers AI against the SNAPSHOT buckets (capped + budget-guarded in
 * lib/budget-methods/custom/categorize.ts); confident matches are persisted
 * as source='ai' and the rest stay bucket-less for manual review. `?map=0`
 * skips the AI pass (used right after a manual assign).
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { captureException } from "@/lib/observability";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { mapUnmappedToCustomBuckets } from "@/lib/budget-methods/custom/categorize";
import type { CustomSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.custom.summary" });

const MAX_TRANSACTIONS = 25;

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): the whole summary is the BUDGET
    // OWNER's. Solo users/owners resolve to themselves.
    const budgetOwnerId = await getBudgetOwnerId(env, user.id);
    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    let summary = await buildCustomMonthSummary(env, budgetOwnerId, monthStart);
    if (!summary) {
      // The dashboard only requests this for clients whose method is custom
      // with a COMPLETED setup — no summary means the snapshot/template is
      // gone underneath them (Gap 7 data-integrity case). Log it with the
      // coach so support can chase the right account; the client UI shows
      // the contact-your-coach state on this 404.
      const [setup, conn] = await Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT completed_at FROM budget_setup
             WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL AND budget_method = 'custom' LIMIT 1`,
          )
          .bind(budgetOwnerId)
          .first<{ completed_at: string | null }>(),
        env.DB_CORE
          .prepare("SELECT coach_id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
          .bind(budgetOwnerId)
          .first<{ coach_id: string }>(),
      ]);
      // Only an integrity issue when a COMPLETED custom setup has no summary
      // behind it — a stray request from a non-custom user is just a 404.
      if (setup?.completed_at) {
        captureException(new Error("custom summary missing for custom-method client"), {
          source: "api/custom/summary",
          userId: budgetOwnerId,
          extra:  { coachId: conn?.coach_id ?? null },
        });
      }
      return notFound("No custom budget setup");
    }

    // Lazy AI pass over whatever is still unmapped, then re-aggregate.
    const skipMapping = req.nextUrl.searchParams.get("map") === "0";
    if (!skipMapping && summary.spend.unmapped.length > 0) {
      const written = await mapUnmappedToCustomBuckets(env, budgetOwnerId, summary.spend.unmapped).catch((err) => {
        log.error("ai_mapping_failed", { userId: user.id, err });
        return 0;
      });
      if (written > 0) {
        summary = (await buildCustomMonthSummary(env, budgetOwnerId, monthStart)) ?? summary;
      }
    }

    const body: CustomSummaryResponse = {
      templateName:       summary.clientSetup.snapshot.name,
      monthlyIncomeCents: summary.setup.monthlyIncomeCents,
      staleBucketCount:   summary.staleBucketCount,
      totalSpentCents:    summary.buckets.reduce((sum, b) => sum + b.actualCents, 0),
      unallocatedCents:   summary.unallocatedCents,
      buckets: summary.buckets.map((b) => ({
        bucketId:    b.bucket.id,
        name:        b.bucket.name,
        description: b.bucket.description,
        colorRamp:   b.bucket.color_ramp,
        targetCents: b.targetCents,
        actualCents: b.actualCents,
        txnCount:    b.txnCount,
        archived:    b.bucket.archived,
      })),
      transactions: summary.spend.transactions.slice(0, MAX_TRANSACTIONS).map((t) => ({
        id:          t.id,
        merchant:    t.merchant,
        amountCents: t.amountCents,
        date:        t.date,
        bucketId:    t.bucketId,
        source:      t.source,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
