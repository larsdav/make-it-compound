/**
 * POST /api/zero-based/mappings — manually assign a transaction to one of
 * the user's zero-based categories. A manual assign replaces any AI row
 * (source becomes 'manual', which always wins).
 *
 * Body: { transactionId, categoryId }.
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
import { dbUpsertMapping } from "@/lib/budget-methods/zero-based/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.zero-based.mappings" });

const bodySchema = z.object({
  transactionId: z.string().min(1).max(128),
  categoryId:    z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  // Household partner view (Gap 2): partners MAY categorize — the mapping is
  // written under the budget owner's user_id so the shared dashboard sees it.
  const budgetOwnerId = await getBudgetOwnerId(env, user.id);
  const core = openWriteSession(env.DB_CORE);
  try {
    // The category must belong to this budget (user_id filtered first) and
    // be active — soft-deleted categories (Gap 13) can't receive new mappings.
    const category = await core
      .prepare(`SELECT id FROM zero_based_categories WHERE user_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`)
      .bind(budgetOwnerId, parsed.data.categoryId)
      .first<{ id: string }>();
    if (!category) {
      return apiError(404, "Category not found", { code: "category_not_found" });
    }

    await dbUpsertMapping(core, budgetOwnerId, parsed.data.transactionId, parsed.data.categoryId, "manual");
    // Re-stamp the semantic-search metadata with the new bucket (best-effort).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, budgetOwnerId, [parsed.data.transactionId]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "zero_based.mapping.saved",
      resourceType: "zero_based_transaction_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { categoryId: parsed.data.categoryId, source: "manual" },
    });
    // Attributed to the acting user (who may be a household partner), not
    // the budget owner the row is written under.
    trackEvent(env, "zero_based.transaction_categorized", {
      user_id: user.id, source: "manual", confidence: null,
    });
    trackEvent(env, "dashboard.transaction_reassigned", {
      user_id: user.id, method: "zero_based",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
