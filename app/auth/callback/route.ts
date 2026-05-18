import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/audit";
import { ensureSubscription } from "@/lib/subscription";

/**
 * Supabase OTP / magic-link callback.
 * After exchanging the code we check MFA status:
 *   - No factors enrolled  → enroll flow (/auth/mfa/enroll)
 *   - Factor enrolled, AAL1 → verify flow (/auth/mfa)
 *   - Already AAL2          → proceed to `next`
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/app";

  if (!code) {
    return NextResponse.redirect(`${origin}/auth/sign-in?error=missing_code`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    return NextResponse.redirect(`${origin}/auth/sign-in?error=link_invalid`);
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    void writeAuditLog(request, { userId: user.id, action: "auth.login", success: true });

    // Bootstrap a 14-day free trial for new self-serve customers. Idempotent —
    // existing users (including the grandfathered legacy_free cohort) keep
    // their current row. We block on this so the subsequent middleware
    // subscription check sees the new row instead of bouncing to /pricing.
    try {
      await ensureSubscription(user.id);
    } catch (err) {
      // Don't fail auth if the subscription bootstrap fails — log it and let
      // the user through; middleware will handle the missing-row case.
      console.error(
        "[auth/callback] ensureSubscription failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Check current assurance level and enrolled factors
  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const currentLevel = aalData?.currentLevel;
  const nextLevel = aalData?.nextLevel;

  // Already at AAL2 — no MFA step needed
  if (currentLevel === "aal2") {
    return NextResponse.redirect(`${origin}${next}`);
  }

  // Has enrolled factors but hasn't completed MFA challenge yet
  if (nextLevel === "aal2") {
    const redirectTo = encodeURIComponent(next);
    return NextResponse.redirect(`${origin}/auth/mfa?next=${redirectTo}`);
  }

  // No factors enrolled — send to enrollment
  const redirectTo = encodeURIComponent(next);
  return NextResponse.redirect(`${origin}/auth/mfa/enroll?next=${redirectTo}`);
}
