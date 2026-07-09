/**
 * GET /r/coach/[code] — coach-referral landing (B2B twin of GET /r/[code]).
 * Validates the code, parks it in the SAME HttpOnly `mic_ref` cookie the
 * consumer landing uses (one first-touch attribution per visitor — the
 * CONVERSION decides the program: consumer signup consumes it in
 * completePostAuth, a fresh coach application consumes it in
 * submitCoachApplyForm), and redirects to /coaches/apply. Invalid/unknown
 * codes still land on /coaches/apply with no cookie — a shared link never
 * looks broken.
 *
 * Next.js routing note: the static `coach` segment wins over the sibling
 * dynamic /r/[code] for /r/coach/* paths ("coach" also fails the 8-char code
 * format, so it could never be a real code).
 *
 * Like the consumer landing, this deliberately does NOT seed the consent-gated
 * `mic_attrib` cookie — `mic_ref` is functional (the visitor clicked a
 * referral link precisely so the referring coach gets credit).
 */

import { NextRequest, NextResponse } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import {
  getReferrerByCode,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE_S,
} from "@/lib/referrals";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.referral.landing" });

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ code: string }> },
) {
  const { code } = await ctx.params;
  const res = NextResponse.redirect(new URL("/coaches/apply", req.url));
  // Per-person share links — never search results (same as /r/[code]).
  res.headers.set("x-robots-tag", "noindex");

  try {
    const env = await getEnvAsync();
    const upper = code.toUpperCase();
    const referrerId = await getReferrerByCode(env, upper);
    if (referrerId) {
      res.cookies.set(REFERRAL_COOKIE, upper, {
        httpOnly: true,
        secure:   true,
        sameSite: "lax",
        path:     "/",
        maxAge:   REFERRAL_COOKIE_MAX_AGE_S,
      });
      // Anonymous — the visitor has no account yet; code + audience are
      // enough to measure link → application conversion.
      track(env, "referral_link_visited", { metadata: { code: upper, audience: "coach" } });
    }
  } catch (err) {
    log.warn("coach_referral_landing_failed", { err });
  }

  return res;
}
