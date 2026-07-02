/**
 * POST /api/account/delete
 *
 * Schedules account deletion for 7 days from now (the grace window).
 * Does NOT hard-delete inline. The grace period gives users a chance to
 * recover; the actual erase is done by the cron worker at
 * /api/jobs/hard-delete.
 *
 * Steps:
 *   1. Validate session and the type-to-confirm phrase
 *   2. scheduleDeletion() — sets the timestamps, revokes sessions globally,
 *      sends the "scheduled" confirmation email
 *   3. Redirect to /auth/deletion-scheduled where the user can cancel
 *
 * Idempotent — calling twice within the grace window preserves the original
 * scheduled date rather than extending it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { headers } from "next/headers";
import { getApiUser } from "@/lib/auth/api-user";
import { createClient, getAccessTokenUnverified } from "@/lib/auth/server";
import { writeAuditLog, auditAction } from "@/lib/audit";
import { validateBody } from "@/lib/validate";
import { accountDeleteRequestSchema } from "@/schemas/api";
import { scheduleDeletion } from "@/lib/lifecycle/deletion";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { apiError, unauthorized, serverError } from "@/lib/api-error";

export async function POST(req: NextRequest) {
  const user = await getApiUser();

  if (!user) return unauthorized();

  // Step-up — account deletion is the most destructive action a user can
  // take. Require a fresh MFA proof when an MFA factor is enrolled. Users
  // without MFA still pass the type-to-confirm gate below.
  const stepUp = await requireRecentMfa({ returnTo: "/app/settings", userId: user.id });
  if (!stepUp.ok) {
    void auditAction({
      userId:  user.id,
      action:  "auth.stepup_required",
      success: true,
      metadata: { for: "account_deletion" },
    });
    return apiError(401, "Confirm with your authenticator app to continue.", {
      code:  "step_up_required",
      extra: { stepUpUrl: stepUp.redirectTo },
    });
  }

  // Type-to-confirm prevents accidental deletion.
  const parsed = await validateBody(req, accountDeleteRequestSchema);
  if (!parsed.ok) return parsed.response;

  // Log intent before doing anything destructive.
  await writeAuditLog(req, {
    userId:       user.id,
    action:       "account_deletion.initiated",
    resourceType: "user",
    resourceId:   user.id,
    success:      true,
  });

  // The caller's access token — scheduleDeletion needs a JWT to revoke every
  // session globally (gotrue's /logout is keyed off a JWT, not a user id).
  // Bearer header for the mobile path, cookie session for web.
  let callerJwt: string | null = null;
  const auth = (await headers()).get("authorization");
  if (auth?.startsWith("Bearer ")) {
    callerJwt = auth.slice("Bearer ".length).trim();
  } else {
    try {
      callerJwt = await getAccessTokenUnverified(await createClient());
    } catch {
      callerJwt = null; // best-effort — deletion still schedules without it
    }
  }

  try {
    const result = await scheduleDeletion(user.id, user.email ?? "", { callerJwt });
    return NextResponse.redirect(new URL("/auth/deletion-scheduled", req.url), {
      status: 303,
      headers: { "X-Deletion-Scheduled-At": result.scheduledAt },
    });
  } catch (err) {
    await writeAuditLog(req, {
      userId:       user.id,
      action:       "account_deletion.failed",
      resourceType: "user",
      resourceId:   user.id,
      success:      false,
      metadata:     { reason: err instanceof Error ? err.message : "unknown" },
    });
    return serverError("Could not schedule deletion. Please try again or contact support.");
  }
}
