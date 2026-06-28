/**
 * POST /api/custom/mappings — manually assign a transaction to one of the
 * user's custom buckets (the dashboard's bucket-pill reassign). A manual
 * assign replaces any AI row (source becomes 'manual', which always wins).
 *
 * Body: { transactionId, bucketId } — bucketId must be one of the buckets in
 * the user's own template SNAPSHOT (user_id filtered first; archived buckets
 * are valid targets so historical re-labeling keeps working).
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
import { dbGetCustomClientSetup, dbUpsertCustomMapping, dbInsertAiCustomMappings } from "@/lib/budget-methods/custom/setup";
import { dbLearnMappingRuleAndBackApply } from "@/lib/budget-methods/mapping-rules";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { resolveHouseholdTxnOwner } from "@/lib/budget-methods/txn-owner";

const log = logger.child({ module: "api.custom.mappings" });

const bodySchema = z.object({
  transactionId: z.string().min(1).max(128),
  bucketId:      z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  // Household partner view (Gap 2): partners MAY categorize. The snapshot
  // buckets + learned rules live under the BUDGET OWNER; the mapping ROW is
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

    const setup = await dbGetCustomClientSetup(core, budgetOwnerId);
    if (!setup) return apiError(404, "No custom budget setup", { code: "setup_not_found" });
    if (!setup.snapshot.buckets.some((b) => b.id === parsed.data.bucketId)) {
      return apiError(404, "Bucket not found", { code: "bucket_not_found" });
    }

    await dbUpsertCustomMapping(core, writerId, parsed.data.transactionId, parsed.data.bucketId, "manual", null);
    // Learn a merchant rule from this manual assign (migration 0097) and
    // back-apply it to the assigner's rest-of-month charges. Rule learned under
    // the OWNER (shared); source read + back-apply + written rows use writerId.
    // Best-effort by contract — never fails the user's assignment. (A rule
    // pointing at an archived snapshot bucket is learnable but inert: apply-time
    // validation only accepts live targets.)
    const ruleMapped: string[] = [];
    try {
      const backApplied = await dbLearnMappingRuleAndBackApply(core, env, budgetOwnerId, "custom", {
        transactionId: parsed.data.transactionId,
        targetId:      parsed.data.bucketId,
      }, writerId);
      await dbInsertAiCustomMappings(
        core, writerId,
        backApplied.map((m) => ({
          transactionId: m.transactionId,
          bucketId:      m.targetId,
          confidence:    1, // deterministic replay of an explicit user decision
          source:        "rule",
        })),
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
      action:       "custom_method.mapping.saved",
      resourceType: "custom_method_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { bucketId: parsed.data.bucketId, source: "manual" },
    });
    trackEvent(env, "dashboard.transaction_reassigned", {
      user_id: user.id, method: "custom",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
