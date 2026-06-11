/**
 * POST /api/sessions/revoke-others — revoke every session except the
 * caller's (mobile mirror of `revokeAllOtherSessionsAction`). Step-up
 * gated. Same Supabase admin signOut caveat as the web action: refresh
 * tokens for other sessions are invalidated best-effort.
 */

import { NextResponse } from "next/server";
import { getApiUser, getApiCallerSid } from "@/lib/auth/api-user";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeAllSessionsForUser } from "@/lib/sessions";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.sessions.revoke-others" });

export async function POST() {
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
    const revokedSids = await revokeAllSessionsForUser(env.DB_CORE, {
      userId: user.id,
      exceptSid: sid,
    });

    try {
      const admin = createAdminClient();
      await admin.auth.admin.signOut(user.id, "others");
    } catch (err) {
      log.error("admin_sign_out_others_failed", { err });
      // Don't fail — our D1 rows are revoked, which is the user-visible win.
    }

    void auditAction({
      userId: user.id,
      action: "auth.sessions_revoked_all",
      success: true,
      metadata: { count: revokedSids.length },
    });
    return NextResponse.json({ ok: true, revoked: revokedSids.length });
  } catch (err) {
    log.error("revoke_others_failed", { userId: user.id, err });
    return serverError();
  }
}
