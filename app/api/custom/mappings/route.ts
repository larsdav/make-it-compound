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
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetCustomClientSetup, dbUpsertCustomMapping } from "@/lib/budget-methods/custom/setup";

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
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetCustomClientSetup(core, user.id);
    if (!setup) return apiError(404, "No custom budget setup", { code: "setup_not_found" });
    if (!setup.snapshot.buckets.some((b) => b.id === parsed.data.bucketId)) {
      return apiError(404, "Bucket not found", { code: "bucket_not_found" });
    }

    await dbUpsertCustomMapping(core, user.id, parsed.data.transactionId, parsed.data.bucketId, "manual", null);
    // Re-stamp the semantic-search metadata with the new bucket (best-effort).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, user.id, [parsed.data.transactionId]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "custom_method.mapping.saved",
      resourceType: "custom_method_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { bucketId: parsed.data.bucketId, source: "manual" },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
