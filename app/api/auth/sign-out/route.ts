import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { track } from "@/lib/analytics/track";
import { writeAuditLog } from "@/lib/audit";

/**
 * POST /api/auth/sign-out
 *
 * Signs the user out server-side via supabase.auth.signOut({ scope: "local" }),
 * which revokes THIS session's refresh token in Supabase's database — not just
 * clears the local cookie.
 *
 * Scope MUST stay "local" (2026-07-01): this route is fired by every web
 * logout INCLUDING the IdleWatcher's automatic 120-min idle timeout. With
 * "global" scope, a laptop tab idling out revoked every device's refresh
 * tokens — the mobile app's next cold-start refresh then got
 * `refresh_token_not_found` (400) and dropped its persisted session (the
 * Sentry `auth_session_dropped` events / "can't stay logged in on mobile").
 * Signing out ALL devices is an explicit, separate action:
 * /api/sessions/revoke-others + revokeAllOtherSessionsAction.
 */
export async function POST(req: NextRequest) {
  const user = await getApiUser();

  // Revoke this session server-side. scope: "local" invalidates the current
  // session's refresh token only — other devices (mobile app) stay signed in.
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });

  if (user) {
    void writeAuditLog(req, { userId: user.id, action: "auth.logout", success: true });
    try {
      track(await getEnvAsync(), "logout", { userId: user.id });
    } catch { /* analytics is best-effort */ }
  }

  return NextResponse.redirect(new URL("/login", req.url), { status: 303 });
}
