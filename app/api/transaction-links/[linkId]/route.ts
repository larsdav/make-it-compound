/**
 * DELETE /api/transaction-links/[linkId]
 *
 * Unlink a transaction→target rule. Soft-deletes (active = 0) so history is
 * preserved and the partial unique index (WHERE active = 1) frees the slot
 * for a re-link. Already-applied ledger rows are NOT reversed (v1 is
 * one-directional); this only stops future auto-applications.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.transaction-links" });

export async function DELETE(
  _req: NextRequest,
  ctx:  { params: Promise<{ linkId: string }> },
) {
  const { linkId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const res = await env.DB_CORE
      .prepare(`UPDATE transaction_links SET active = 0 WHERE id = ? AND active = 1 AND ${scope.sql}`)
      .bind(linkId, ...scope.binds)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return notFound();
  } catch (err) {
    log.error("delete_failed", { userId: user.id, linkId, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "transaction_link.removed", resourceType: "transaction_link",
    resourceId: linkId, success: true,
  });
  return NextResponse.json({ ok: true });
}
