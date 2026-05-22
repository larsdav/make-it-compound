"use server";

import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { issueRecoveryCodes, unusedRecoveryCodeCount } from "@/lib/mfa/recovery-codes";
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
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalData?.currentLevel !== "aal2") {
    return { ok: false, error: "Verify with your authenticator app before regenerating." };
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
