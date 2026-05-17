import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/audit";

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
    return NextResponse.redirect(
      `${origin}/auth/sign-in?error=${encodeURIComponent(error.message)}`
    );
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    void writeAuditLog(request, { userId: user.id, action: "auth.login", success: true });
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
