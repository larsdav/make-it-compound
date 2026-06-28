/**
 * POST /api/fifty-thirty-twenty/mappings — manually assign a transaction to
 * one of the three buckets (the dashboard's bucket-pill reassign). A manual
 * assign replaces any AI row (source becomes 'manual', which always wins).
 *
 * Body: { transactionId, bucket, categoryId? } — categoryId, when given,
 * must be one of the user's own example categories; omitted/null means
 * bucket-only (still counts toward the bucket's actual).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBucketMapping, dbInsertAiBucketMappings } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { dbLearnMappingRuleAndBackApply } from "@/lib/budget-methods/mapping-rules";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { resolveHouseholdTxnOwner } from "@/lib/budget-methods/txn-owner";

const log = logger.child({ module: "api.fifty-thirty-twenty.mappings" });

const bodySchema = z.object({
  transactionId: z.string().min(1).max(128),
  bucket:        z.enum(["needs", "wants", "savings"]),
  categoryId:    z.string().uuid().nullable().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  // Household partner view (Gap 2): partners MAY categorize. The example
  // categories + learned rules live under the BUDGET OWNER; the mapping ROW is
  // stamped with the TRANSACTION's owner (writerId) so the household spend read
  // finds it.
  const budgetOwnerId = await getBudgetOwnerId(env, user.id);
  const core = openWriteSession(env.DB_CORE);
  try {
    // Resolve the transaction's owner within the viewer's household (visibility
    // check + the user_id the mapping row must carry).
    const writerId = await resolveHouseholdTxnOwner(env, user.id, parsed.data.transactionId);
    if (!writerId) {
      return apiError(404, "Transaction not found", { code: "transaction_not_found" });
    }

    const categoryId = parsed.data.categoryId ?? null;
    if (categoryId) {
      // The category must belong to this budget (user_id filtered first).
      const category = await core
        .prepare(`SELECT id FROM fifty_thirty_twenty_categories WHERE user_id = ? AND id = ? LIMIT 1`)
        .bind(budgetOwnerId, categoryId)
        .first<{ id: string }>();
      if (!category) {
        return apiError(404, "Category not found", { code: "category_not_found" });
      }
    }

    await dbUpsertBucketMapping(core, writerId, parsed.data.transactionId, parsed.data.bucket, categoryId, "manual");
    // Learn a merchant rule from this manual assign (migration 0097) and
    // back-apply it to the assigner's rest-of-month charges. Rule learned under
    // the OWNER (shared); source read + back-apply + written rows use writerId.
    // Best-effort by contract — never fails the user's assignment.
    const ruleMapped: string[] = [];
    try {
      const backApplied = await dbLearnMappingRuleAndBackApply(core, env, budgetOwnerId, "fifty_thirty_twenty", {
        transactionId: parsed.data.transactionId,
        targetId:      parsed.data.bucket,
      }, writerId);
      await dbInsertAiBucketMappings(
        core, writerId,
        backApplied.map((m) => ({ transactionId: m.transactionId, bucket: parsed.data.bucket, categoryId: null })),
        "rule",
      );
      for (const m of backApplied) ruleMapped.push(m.transactionId);
    } catch (err) {
      log.warn("rule_learn_failed", { userId: user.id, err: String(err) });
    }
    // Re-stamp the semantic-search metadata with the new bucket (best-effort).
    // Embeddings are per-user namespaced → use the transaction owner.
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, writerId, [parsed.data.transactionId, ...ruleMapped]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "fifty_thirty_twenty.mapping.saved",
      resourceType: "fifty_thirty_twenty_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { bucket: parsed.data.bucket, categoryId, source: "manual" },
    });
    trackEvent(env, "dashboard.transaction_reassigned", {
      user_id: user.id, method: "fifty_thirty_twenty",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
