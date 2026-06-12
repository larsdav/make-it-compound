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
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBucketMapping } from "@/lib/budget-methods/fifty-thirty-twenty/setup";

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
  const core = openWriteSession(env.DB_CORE);
  try {
    const categoryId = parsed.data.categoryId ?? null;
    if (categoryId) {
      // The category must belong to this user (user_id filtered first).
      const category = await core
        .prepare(`SELECT id FROM fifty_thirty_twenty_categories WHERE user_id = ? AND id = ? LIMIT 1`)
        .bind(user.id, categoryId)
        .first<{ id: string }>();
      if (!category) {
        return apiError(404, "Category not found", { code: "category_not_found" });
      }
    }

    await dbUpsertBucketMapping(core, user.id, parsed.data.transactionId, parsed.data.bucket, categoryId, "manual");
    // Re-stamp the semantic-search metadata with the new bucket (best-effort).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, user.id, [parsed.data.transactionId]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "fifty_thirty_twenty.mapping.saved",
      resourceType: "fifty_thirty_twenty_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { bucket: parsed.data.bucket, categoryId, source: "manual" },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
