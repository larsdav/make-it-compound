"use server";

import { createClient } from "@/lib/auth/server";
import { stampStepUp } from "@/lib/mfa/step-up";
import { auditAction } from "@/lib/audit";

/**
 * Called from MfaVerifyForm after a successful TOTP verify. Confirms the
 * session reached AAL2 server-side, then stamps the `mic-mfa-step` cookie
 * so subsequent sensitive actions can see "MFA was just done".
 *
 * Failing this call is non-fatal — the user is still authenticated, they
 * just won't have the step-up token. They'll be challenged again if they
 * try a sensitive action immediately.
 */
export async function markMfaVerifiedAction(): Promise<{ ok: boolean }> {
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data?.currentLevel !== "aal2") return { ok: false };

    await stampStepUp();

    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      void auditAction({
        userId:  user.id,
        action:  "auth.stepup_verified",
        success: true,
      });
    }

    return { ok: true };
  } catch {
    return { ok: false };
  }
}
