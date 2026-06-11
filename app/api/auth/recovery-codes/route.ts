/**
 * GET  /api/auth/recovery-codes — how many unused codes remain.
 * POST /api/auth/recovery-codes — regenerate (returns the new codes ONCE).
 *
 * Mobile mirror of recovery-codes-actions.ts; both call
 * lib/mfa/recovery-codes. POST is step-up gated (regenerating invalidates
 * the "lost device" fallback) and requires an aal2 token.
 *
 * Stable error codes: step_up_required | mfa_not_enrolled.
 */

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { issueRecoveryCodes, unusedRecoveryCodeCount } from "@/lib/mfa/recovery-codes";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.auth.recovery-codes" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const env = await getEnvAsync();
    const unused = await unusedRecoveryCodeCount(env.DB_CORE, user.id);
    return NextResponse.json({ unused });
  } catch (err) {
    log.error("status_failed", { userId: user.id, err });
    return serverError();
  }
}

/** aal2 check over bearer — the web action asks supabase-js; here we read
 *  the verified token's claim directly. */
async function callerIsAal2(): Promise<boolean> {
  try {
    const h = await headers();
    const auth = h.get("authorization");
    if (!auth?.startsWith("Bearer ")) return false;
    const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
    const fast = await verifyAccessTokenString(auth.slice("Bearer ".length).trim());
    return fast?.aal === "aal2";
  } catch {
    return false;
  }
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  if (!(await callerIsAal2())) {
    return apiError(403, "Verify with your authenticator app before regenerating.", {
      code: "mfa_not_enrolled",
    });
  }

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
    const codes = await issueRecoveryCodes(env.DB_CORE, user.id);
    void auditAction({
      userId: user.id,
      action: "auth.mfa_recovery_codes_regenerated",
      success: true,
      metadata: { count: codes.length },
    });
    return NextResponse.json({ codes });
  } catch (err) {
    log.error("regenerate_failed", { userId: user.id, err });
    return serverError();
  }
}
