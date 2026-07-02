import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import {
  checkAndRefreshActivity,
  ACTIVITY_COOKIE_NAME,
  COOKIE_MAX_AGE_S,
} from "@/lib/session-timeout";

/**
 * GET /api/auth/ping
 *
 * Hit by IdleWatcher when the user clicks "Stay signed in" on the inactivity
 * warning toast. This route sits OUTSIDE the middleware matcher, so the
 * middleware never refreshes `mic-activity` here — the route refreshes the
 * cookie ITSELF (2026-07-01 audit follow-up; before this, the button reset
 * only the client-side timer and the server-side idle window kept running
 * until the next real navigation).
 *
 * Semantics mirror the middleware's timeout block, minus the JWT `amr`
 * anchor (not derivable here): a valid cookie refreshes `last_active`
 * preserving `issued`; an expired/over-cap/tampered cookie returns 401 so
 * IdleWatcher signs the tab out; a missing/malformed cookie re-mints. The
 * absolute 12h cap stays authoritative regardless — the middleware re-checks
 * it against the verified JWT anchor on the next real navigation, so nothing
 * minted here can extend the ceiling.
 */
export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });

  const secret = process.env.SESSION_TIMEOUT_SECRET;
  const result = await checkAndRefreshActivity(
    req.cookies.get(ACTIVITY_COOKIE_NAME)?.value,
    secret,
    null, // no locally-verified JWT claims here — cookie `issued` is the fallback
  );

  if (!result.valid && (result.reason === "expired" || result.reason === "max_session" || result.reason === "bad_signature")) {
    // The session is already past a cap (or the cookie was tampered with) —
    // "Stay signed in" must not revive it. 401 makes IdleWatcher fall through
    // to its sign-out path; the middleware redirects the next navigation.
    const res = NextResponse.json({ ok: false, reason: result.reason }, { status: 401 });
    res.cookies.delete(ACTIVITY_COOKIE_NAME);
    return res;
  }

  const res = NextResponse.json({ ok: true });
  if (result.newCookie) {
    // Same attributes as the middleware's final-response write.
    res.cookies.set(ACTIVITY_COOKIE_NAME, result.newCookie, {
      httpOnly: true,
      secure:   true,
      sameSite: "lax",
      path:     "/",
      maxAge:   COOKIE_MAX_AGE_S,
    });
  }
  return res;
}
