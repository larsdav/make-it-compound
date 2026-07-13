"use server";

import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { invalidateMfaEnrollment } from "@/lib/auth/mfa-enrollment-cache";
import { auditAction } from "@/lib/audit";

/**
 * Remove the user's verified TOTP factor — the first half of the "replace
 * authenticator" flow on the security settings page. The client then routes
 * the user straight to /auth/mfa/enroll to set up their new device.
 *
 * MFA is mandatory (see lib/auth/post-login.ts), so this never leaves an
 * account permanently without a second factor: the next login forces
 * re-enrollment, and the replace flow walks the user into enrollment
 * immediately.
 *
 * Requires a fresh MFA proof (step-up): swapping the second factor is as
 * sensitive as regenerating recovery codes — a wandering AAL2 session must
 * not be able to re-bind the account to an attacker's device. Mirrors the
 * gate in regenerateRecoveryCodesAction.
 */
export async function removeAuthenticatorAction(): Promise<
  | { ok: true }
  | { ok: false; error: string; stepUpUrl?: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  const { data: aalData } = await getAssuranceLevelQuiet(supabase);
  if (aalData?.currentLevel !== "aal2") {
    return { ok: false, error: "Verify with your authenticator app before replacing it." };
  }

  const stepUp = await requireRecentMfa({ returnTo: "/app/settings/security", userId: user.id });
  if (!stepUp.ok) {
    return {
      ok: false,
      error: "Confirm with your authenticator app to continue.",
      stepUpUrl: stepUp.redirectTo,
    };
  }

  const { data: factors } = await supabase.auth.mfa.listFactors();
  const verified = factors?.totp?.filter((f) => f.status === "verified") ?? [];
  for (const f of verified) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    if (error) {
      return { ok: false, error: "Could not remove the authenticator. Please try again." };
    }
  }

  // Factor removed — bust the /api MFA-gate enrollment cache (best-effort) so
  // the account isn't treated as enrolled after it's gone.
  try {
    const env = await getEnvAsync();
    await invalidateMfaEnrollment(env.KV_CACHE, user.id);
  } catch {
    // Non-fatal — the cache TTL clears it within 5 min regardless.
  }

  void auditAction({
    userId:   user.id,
    action:   "auth.mfa_removed",
    success:  true,
    metadata: { reason: "replace" },
  });

  return { ok: true };
}
