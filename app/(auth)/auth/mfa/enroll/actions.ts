"use server";

import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { issueRecoveryCodes } from "@/lib/mfa/recovery-codes";
import { stampStepUp } from "@/lib/mfa/step-up";
import { invalidateMfaEnrollment } from "@/lib/auth/mfa-enrollment-cache";
import { auditAction } from "@/lib/audit";

/**
 * Issue a fresh set of MFA recovery codes for the currently-signed-in
 * user. Called from the enrollment form after a TOTP factor has been
 * verified — the AAL2 check below ensures we can't be tricked into
 * issuing codes for an unverified session.
 *
 * Returns the plaintext codes ONCE. The UI must display + acknowledge
 * before discarding; the server has only hashes after this call returns.
 */
export async function issueRecoveryCodesAction(): Promise<
  | { ok: true; codes: string[] }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  // Require AAL2 — the caller must have completed TOTP verification.
  // This prevents an attacker with stolen aal1 cookies from issuing
  // recovery codes that would let them bypass the factor we're about
  // to enroll.
  const { data: aalData } = await getAssuranceLevelQuiet(supabase);
  if (aalData?.currentLevel !== "aal2") {
    return { ok: false, error: "Complete two-factor setup before issuing recovery codes." };
  }

  const env = await getEnvAsync();
  const codes = await issueRecoveryCodes(env.DB_CORE, user.id);

  // Reaching this point means the user just enrolled + verified a TOTP
  // factor — stamp the step-up cookie so they don't get re-challenged on
  // the very next sensitive action.
  await stampStepUp(user.id);

  // The user now HAS a verified factor — bust the /api MFA-gate enrollment
  // cache so a straggler aal1 bearer request is re-evaluated against truth.
  await invalidateMfaEnrollment(env.KV_CACHE, user.id);

  // SOC2 CC7.2 — record the factor enrollment itself (the removal counterpart
  // auth.mfa_removed is already logged, so without this the trail was
  // asymmetric: a rogue enrollment during a compromise was invisible).
  void auditAction({
    userId:       user.id,
    action:       "auth.mfa_enrolled",
    resourceType: "user",
    success:      true,
  });

  void auditAction({
    userId: user.id,
    action: "auth.mfa_recovery_codes_issued",
    success: true,
    metadata: { count: codes.length },
  });

  return { ok: true, codes };
}
