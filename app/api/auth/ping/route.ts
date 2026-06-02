import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";

/**
 * GET /api/auth/ping
 *
 * No-op endpoint hit by IdleWatcher when the user clicks "Stay signed in"
 * on the inactivity warning toast. Middleware sees the request, refreshes
 * the mic-activity cookie, and the timer resets on the next render. The
 * route itself just verifies the session is still valid so we don't keep
 * a logged-out tab alive by accident.
 */
export async function GET() {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });
  return NextResponse.json({ ok: true });
}
