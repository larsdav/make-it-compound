/**
 * DELETE /api/sessions/[id] — revoke one session (mobile mirror of
 * `revokeSessionAction`). Step-up gated, same as the web action's caller
 * page. Refuses to revoke the caller's CURRENT session (sign out instead).
 *
 * Stable error codes: step_up_required | current_session | not_found.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser, getApiCallerSid } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeSessionById } from "@/lib/sessions";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";
import { unauthorized, apiError, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.sessions.revoke" });

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const stepUp = await requireRecentMfa({
    returnTo: "/app/settings/security",
    userId: user.id,
  });
  if (!stepUp.ok) {
    return apiError(401, "Confirm with your authenticator app to continue.", {
      code: "step_up_required",
      extra: { stepUpUrl: stepUp.redirectTo },
    });
  }

  try {
    const env = await getEnvAsync();
    const sid = await getApiCallerSid();
    const row = await revokeSessionById(env.DB_CORE, { sessionId: id, userId: user.id });
    if (!row) return notFound();

    if (row.supabase_sid && sid && row.supabase_sid === sid) {
      return apiError(400, "Use Sign out to end your current session.", {
        code: "current_session",
      });
    }

    void auditAction({
      userId:       user.id,
      action:       "auth.session_revoked",
      resourceType: "active_session",
      resourceId:   id,
      success:      true,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("revoke_failed", { userId: user.id, sessionId: id, err });
    return serverError();
  }
}
