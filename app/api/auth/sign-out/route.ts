import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getApiUser } from "@/lib/auth/api-user";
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
  const user = await getApiUser();

  // Revoke the session server-side. scope: "global" invalidates all refresh
  // tokens for this user, not just the current device.
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "global" });

  if (user) {
    void writeAuditLog(req, { userId: user.id, action: "auth.logout", success: true });
  }

  return NextResponse.redirect(new URL("/auth/sign-in", req.url), { status: 303 });
}
