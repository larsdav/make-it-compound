/**
 * GET /api/budget/bucket-transactions
 *
 * Budget drill-down: the transactions mapped to one budget bucket/category for
 * the live budget month — "tap an envelope / category / bucket to see what's
 * inside it" on the budget dashboard (web + mobile).
 *
 * Query params:
 *   bucket_id  REQUIRED — envelope id, zero-based category id, custom bucket
 *              id, or the 50/30/20 bucket key ('needs'|'wants'|'savings').
 *
 * Owner-scoped + reconciliation-exact: `spentCents` equals the bucket's spend
 * bar on the budget dashboard (refunds netted, explicit mappings counted
 * regardless of category kind / one-off flag), because the read mirrors the
 * method's spend helper exactly. The month is always the live budget month
 * (matches the summary endpoints — the only month the dashboards show).
 *
 * Only the four mapping-table methods expose a drill-down. plan_ahead infers
 * its buckets from merchant matching (no stored mapping) and PYF has no
 * buckets by design — both return 409 `no_drilldown`.
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { listEnvelopeMonthTransactions } from "@/lib/budget-methods/envelope/setup";
import {
  listZeroBasedMonthTransactions,
  listCustomMonthTransactions,
  listFiftyThirtyTwentyMonthTransactions,
  type BucketDrilldownResult,
} from "@/lib/budget-methods/bucket-drilldown";
import type {
  BucketTransactionsResponse,
  BucketTransactionRow,
} from "@/schemas/api/responses";

const log = logger.child({ module: "api.budget.bucket-transactions" });

const querySchema = z.object({
  bucket_id: z.string().min(1).max(100),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return badRequest("Invalid query", parsed.error.flatten());
  const { bucket_id: bucketId } = parsed.data;

  try {
    const env = await getEnvAsync();

    // Resolve the method + budget owner (Gap 2 partner view). Framing only on
    // a COMPLETED setup — an in-progress setup has no dashboard to drill into.
    const ctx = await getMethodPageContext(env, user.id);
    const method = framedMethod(ctx);
    if (!method) return notFound("No budget setup");

    const now = new Date();
    const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    let result: BucketDrilldownResult;
    switch (method) {
      case "envelope": {
        // Envelope's lister returns `envelopeName`; normalize to the shared shape.
        const env_ = await listEnvelopeMonthTransactions(env, ctx.budgetOwnerId, month, bucketId);
        result = { bucketName: env_.envelopeName, spentCents: env_.spentCents, transactions: env_.transactions };
        break;
      }
      case "zero_based":
        result = await listZeroBasedMonthTransactions(env, ctx.budgetOwnerId, month, bucketId);
        break;
      case "custom":
        result = await listCustomMonthTransactions(env, ctx.budgetOwnerId, month, bucketId);
        break;
      case "fifty_thirty_twenty":
        result = await listFiftyThirtyTwentyMonthTransactions(env, ctx.budgetOwnerId, month, bucketId);
        break;

      case "plan_ahead":
      case "pay_yourself_first":
        // Inferred buckets (plan_ahead) / no buckets (PYF) — no drill-down.
        return apiError(409, "This budget method has no bucket drill-down", { code: "no_drilldown" });

      default:
        return apiError(409, "Bucket drill-down not available for this method", { code: "no_drilldown" });
    }

    if (result.bucketName === null) return notFound("Bucket not found");

    const rows: BucketTransactionRow[] = result.transactions.map((t) => ({
      id:               t.id,
      date:             t.date,
      merchantName:     t.merchantName,
      name:             t.name,
      amountCents:      t.amountCents,
      categoryId:       t.categoryId,
      accountId:        t.accountId,
      notes:            t.notes,
      pending:          t.pending,
      logoUrl:          t.logoUrl,
      createdAt:        t.createdAt,
      excludedFromRate: t.excludedFromRate,
      isManual:         t.isManual,
      mappingSource:    t.source,
      ownerId:          t.ownerId,
    }));

    const body: BucketTransactionsResponse = {
      method,
      bucketId,
      bucketName: result.bucketName,
      month,
      spentCents: result.spentCents,
      transactions: rows,
    };
    // Mutates with categorize/split like the txn list — short fresh window.
    return jsonPrivate(body, { maxAge: 30 });
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
