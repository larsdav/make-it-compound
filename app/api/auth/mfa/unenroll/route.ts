/**
 * POST /api/auth/mfa/unenroll — remove the caller's verified TOTP factor(s).
 *
 * Mobile mirror of removeAuthenticatorAction
 * (app/(app)/app/settings/mfa-actions.ts). BOTH must be step-up gated:
 * swapping/removing the second factor is as sensitive as regenerating recovery
 * codes — a wandering AAL2 session must not be able to re-bind the account to
 * an attacker's device. Before this route existed the mobile app called
 * `supabase.auth.mfa.unenroll()` directly with NO fresh MFA proof
 * (2026-07-02 step-up bypass): the client-side call can't be gated, so the
 * unenroll is performed here, server-side, behind the gate, via the
 * service-role admin API.
 *
 * MFA is mandatory (lib/auth/post-login.ts), so removal never leaves an
 * account permanently without a second factor — the next login forces
 * re-enrollment, and the mobile replace flow walks the user into enrollment.
 *
 * Gate: aal2 bearer token + fresh step-up proof (`x-mic-step-up` header,
 * minted by /api/auth/step-up).
 *
 * Stable error codes: step_up_required | mfa_not_enrolled.
 */

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createAdminClient } from "@/lib/auth/admin";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { invalidateMfaEnrollment } from "@/lib/auth/mfa-enrollment-cache";
import { auditAction } from "@/lib/audit";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.auth.mfa.unenroll" });

/** aal2 check over bearer — the web action asks supabase-js; here we read the
 *  verified token's claim directly. Mirrors the recovery-codes route. */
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
    return apiError(403, "Verify with your authenticator app before removing it.", {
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
    const admin = createAdminClient();
    const { data, error: listErr } = await admin.auth.admin.mfa.listFactors({
      userId: user.id,
    });
    if (listErr) {
      log.error("list_failed", { userId: user.id, err: listErr });
      return serverError();
    }
    const verified = (data?.factors ?? []).filter(
      (f) => f.factor_type === "totp" && f.status === "verified",
    );
    for (const f of verified) {
      const { error: delErr } = await admin.auth.admin.mfa.deleteFactor({
        id: f.id,
        userId: user.id,
      });
      if (delErr) {
        log.error("delete_failed", { userId: user.id, factorId: f.id, err: delErr });
        return apiError(500, "Could not remove the authenticator. Please try again.");
      }
    }

    // Factors removed — bust the /api MFA-gate enrollment cache (best-effort)
    // so the now-factorless account isn't treated as enrolled.
    try {
      const env = await getEnvAsync();
      await invalidateMfaEnrollment(env.KV_CACHE, user.id);
    } catch {
      // Non-fatal — the cache TTL clears it within 5 min regardless.
    }

    void auditAction({
      userId: user.id,
      action: "auth.mfa_removed",
      success: true,
      metadata: { reason: "replace", transport: "bearer", count: verified.length },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("unenroll_failed", { userId: user.id, err });
    return serverError();
  }
}
