/**
 * POST /api/sessions/revoke-others — revoke every session except the
 * caller's (mobile mirror of `revokeAllOtherSessionsAction`). Step-up
 * gated. Supabase refresh tokens for the other sessions are revoked
 * best-effort via /logout?scope=others, keyed off the caller's JWT.
 */

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getApiUser, getApiCallerSid } from "@/lib/auth/api-user";
import { createAdminClient } from "@/lib/auth/admin";
import { createClient } from "@/lib/auth/server";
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

    // Revoke the refresh tokens of every OTHER session in Supabase. The
    // /logout?scope=others endpoint is keyed off the CALLER's JWT (it keeps
    // that session, destroys the rest). Mobile Bearer path: hand the raw
    // access token to admin.signOut — its first parameter is a JWT (fixed
    // 2026-07-01: passing `user.id` there made gotrue 401 and the catch
    // swallowed it, so no Supabase token was ever revoked). Cookie path
    // (web caller): the user-scoped client does the same via its session.
    try {
      const auth = (await headers()).get("authorization");
      if (auth?.startsWith("Bearer ")) {
        const admin = createAdminClient();
        const { error } = await admin.auth.admin.signOut(
          auth.slice("Bearer ".length).trim(),
          "others",
        );
        if (error) throw error;
      } else {
        const supabase = await createClient();
        const { error } = await supabase.auth.signOut({ scope: "others" });
        if (error) throw error;
      }
    } catch (err) {
      log.error("sign_out_others_failed", { err });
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
