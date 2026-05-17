import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/audit";

/**
 * POST /api/auth/sign-out
 *
 * Signs the user out server-side via supabase.auth.signOut({ scope: "global" }),
 * which revokes the refresh token in Supabase's database — not just clears the
 * local cookie. "global" scope invalidates ALL sessions for this user across
 * all devices.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  // Revoke the session server-side. scope: "global" invalidates all refresh
  // tokens for this user, not just the current device.
  await supabase.auth.signOut({ scope: "global" });

  if (user) {
    void writeAuditLog(req, { userId: user.id, action: "auth.logout", success: true });
  }

  return NextResponse.redirect(new URL("/auth/sign-in", req.url), { status: 303 });
}
