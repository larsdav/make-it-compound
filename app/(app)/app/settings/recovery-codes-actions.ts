"use server";

import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { issueRecoveryCodes, unusedRecoveryCodeCount } from "@/lib/mfa/recovery-codes";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";

/**
 * Regenerate the user's MFA recovery codes. Invalidates the entire prior
 * unused set in a single atomic batch and returns the new plaintexts.
 *
 * Requires the caller to be at AAL2 — if a stolen aal1 session could
 * regenerate codes, the attacker could lock the real user out.
 */
export async function regenerateRecoveryCodesAction(): Promise<
  | { ok: true; codes: string[] }
  | { ok: false; error: string; stepUpUrl?: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  const { data: aalData } = await getAssuranceLevelQuiet(supabase);
  if (aalData?.currentLevel !== "aal2") {
    return { ok: false, error: "Verify with your authenticator app before regenerating." };
  }

  // Step-up — regenerating recovery codes is high-impact (invalidates the
  // user's "lost device" fallback). Require a fresh MFA proof.
  const stepUp = await requireRecentMfa({ returnTo: "/app/settings", userId: user.id });
  if (!stepUp.ok) {
    return {
      ok: false,
      error: "Confirm with your authenticator app to continue.",
      stepUpUrl: stepUp.redirectTo,
    };
  }

  const env = await getEnvAsync();
  const codes = await issueRecoveryCodes(env.DB_CORE, user.id);

  void auditAction({
    userId: user.id,
    action: "auth.mfa_recovery_codes_regenerated",
    success: true,
    metadata: { count: codes.length },
  });

  return { ok: true, codes };
}

/** Used by the settings page to show how many codes the user has left. */
export async function getRecoveryCodeStatusAction(): Promise<{ unused: number }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { unused: 0 };
  const env = await getEnvAsync();
  return { unused: await unusedRecoveryCodeCount(env.DB_CORE, user.id) };
}
