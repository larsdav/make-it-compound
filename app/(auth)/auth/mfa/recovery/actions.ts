"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { consumeRecoveryCode, deleteAllRecoveryCodes } from "@/lib/mfa/recovery-codes";
import { stampStepUp } from "@/lib/mfa/step-up";
import { invalidateMfaEnrollment } from "@/lib/auth/mfa-enrollment-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mfa-recovery.actions" });
import { rateLimitKv } from "@/lib/rate-limit";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";

/**
 * Redeem an MFA recovery code.
 *
 * Caller must already hold a valid Supabase session at AAL1 — i.e. they
 * passed the magic-link / OTP step but the MFA gate at /auth/mfa is
 * blocking them at aal1<aal2. This path is the lost-device fallback.
 *
 * On success (EVERY TOTP factor deleted):
 *   1. Mark the code consumed (single-use, atomic).
 *   2. Delete the user's TOTP factor via admin API — the lost device is
 *      presumed compromised. (Decision from session: "Force MFA re-enroll".)
 *   3. Delete remaining recovery codes — the old factor + code set is
 *      retired together; the user gets a fresh set after re-enrolling.
 *   4. Return ok=true. The page redirects to /auth/mfa/enroll where the
 *      user sets up a new factor and gets new recovery codes.
 *
 * If step 2 fails (transient admin-API/network error) the factor is STILL
 * enrolled, so we must NOT run steps 3–4: wiping the remaining recovery codes
 * while the TOTP factor survives would strand the user enrolled-but-code-less
 * (the middleware keeps pinning them at /auth/mfa with no way to verify AND no
 * code left to redeem — a permanent lockout). Instead we keep the remaining
 * codes, skip step-up, and return ok=false so they can retry once it clears.
 */
const inputSchema = z.object({
  code: z.string().min(1).max(64),
});

export async function redeemRecoveryCodeAction(
  input: { code: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid code." };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  // Rate-limit redemption attempts per user to make brute force infeasible
  // even with a stolen session cookie. 8 unused codes × 32^10 keyspace
  // means 10/window is generous and won't trip on a legitimate user
  // mistyping once. KV-backed (not the per-isolate in-memory limiter) so the
  // cap actually holds across Cloudflare isolates/colos — a brute-force
  // attacker can't reset their budget just by landing on a fresh isolate.
  const headerStore = await headers();
  const ip =
    headerStore.get("cf-connecting-ip") ??
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const env = await getEnvAsync();
  const perUser = await rateLimitKv(env.KV_CACHE, `mfa_recovery:user:${user.id}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
  const perIp   = await rateLimitKv(env.KV_CACHE, `mfa_recovery:ip:${ip}`,        20, AUTH_RATE_LIMIT_WINDOW_MS);
  if (!perUser.allowed || !perIp.allowed) {
    return { ok: false, error: "Too many attempts. Please wait a few minutes." };
  }

  const consumed = await consumeRecoveryCode(env.DB_CORE, user.id, parsed.data.code);

  if (!consumed) {
    void auditAction({
      userId: user.id,
      action: "auth.mfa_recovery_code_failed",
      success: false,
    });
    return { ok: false, error: "That code is invalid or has already been used." };
  }

  // Delete every TOTP factor on the account via admin API. The user must
  // re-enroll after this, which is the whole point of the "lost device"
  // recovery flow: the old factor is presumed compromised. Track whether the
  // wipe fully succeeded — we may only retire the remaining recovery codes
  // (the sole other way back in) once the factor is actually gone.
  let factorsCleared = true;
  try {
    const admin = createAdminClient();
    // `admin.auth.admin.mfa.*` is the service-role MFA management API —
    // distinct from `admin.auth.mfa.*` which is the end-user-session one
    // (and can't operate on arbitrary userIds).
    const { data: factors } = await admin.auth.admin.mfa.listFactors({ userId: user.id });
    const allFactors = factors?.factors ?? [];
    for (const f of allFactors) {
      await admin.auth.admin.mfa.deleteFactor({ userId: user.id, id: f.id });
    }
  } catch (err) {
    // Admin deletion failed — the factor is still enrolled. Bail out BEFORE
    // wiping the remaining recovery codes: doing so would leave the user
    // enrolled-but-code-less and permanently locked out (middleware keeps
    // pinning them at /auth/mfa with the factor present and no code to redeem).
    // The one code they just spent is gone, but their other codes survive so
    // they can retry once this transient admin-API/network glitch clears.
    factorsCleared = false;
    log.error("mfa_delete_factor_failed", { err });
  }

  if (!factorsCleared) {
    void auditAction({
      userId: user.id,
      action: "auth.mfa_recovery_code_used",
      success: false,
      metadata: { ip, reason: "factor_delete_failed" },
    });
    return {
      ok: false,
      error: "Couldn't remove your old authenticator. Please try again in a moment.",
    };
  }

  // Retire the remaining codes — a fresh batch is issued during re-enroll.
  await deleteAllRecoveryCodes(env.DB_CORE, user.id);

  // Every TOTP factor was just deleted (the lost-device wipe) — the account is
  // now factorless until re-enroll. Bust the /api MFA-gate enrollment cache so
  // it stops treating an aal1 session for this user as "enrolled → block".
  await invalidateMfaEnrollment(env.KV_CACHE, user.id);

  // Recovery-code consumption proves device ownership the same way TOTP
  // does — stamp step-up so the user can hit sensitive actions during
  // the re-enroll flow without an extra challenge.
  await stampStepUp(user.id);

  void auditAction({
    userId: user.id,
    action: "auth.mfa_recovery_code_used",
    success: true,
    metadata: { ip },
  });

  return { ok: true };
}
