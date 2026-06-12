/**
 * POST /api/coach/clients/[clientId]/acknowledge-method-change — dismiss the
 * "method changed — review recommended" banner on the coach client card
 * (Sprint 5). Sets coach_connections.method_changed_reviewed = 1;
 * method_changed_at is kept for the record (and in case the client changes
 * again, which re-zeros the reviewed flag).
 *
 * Gate: real active coach connection only (admin bypass refused) — the
 * banner is the coach's own workflow state.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { assertCoachAccess } from "@/lib/coach/access";

const log = logger.child({ module: "api.coach.acknowledge-method-change" });

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  const env = await getEnvAsync();
  try {
    const core = openWriteSession(env.DB_CORE);
    await core
      .prepare(
        `UPDATE coach_connections
         SET method_changed_reviewed = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE coach_id = ? AND customer_id = ? AND status = 'active'`,
      )
      .bind(user.id, clientId)
      .run();

    void auditAction({
      userId:       user.id,
      action:       "coach.client.method_change.acknowledged",
      resourceType: "coach_connection",
      resourceId:   clientId,
      success:      true,
    });

    await flushBookmark(core);
    return NextResponse.json({ acknowledged: true });
  } catch (err) {
    log.error("acknowledge_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}
