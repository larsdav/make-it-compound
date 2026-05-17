import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/auth/sign-out
 *
 * Signs the user out server-side via supabase.auth.signOut({ scope: "global" }),
 * which revokes the refresh token in Supabase's database — not just clears the
 * local cookie. "global" scope invalidates ALL sessions for this user across
 * all devices.
 */
export async function POST(_req: NextRequest) {
  const supabase = await createClient();

  // Revoke the session server-side. scope: "global" invalidates all refresh
  // tokens for this user, not just the current device.
  await supabase.auth.signOut({ scope: "global" });

  return NextResponse.redirect(new URL("/auth/sign-in", _req.url), { status: 303 });
}
