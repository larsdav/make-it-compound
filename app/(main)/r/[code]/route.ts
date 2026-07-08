/**
 * GET /r/[code] — referral landing (growth WS-9). Validates the code, parks
 * it in the HttpOnly `mic_ref` cookie for completePostAuth to consume at
 * first profile creation, and redirects to /signup. Invalid/unknown codes
 * still land on /signup with no cookie — a shared link never looks broken.
 *
 * Deliberately does NOT seed the `mic_attrib` attribution cookie: that cookie
 * is consent-gated behind the banner (WS-1), and the referral source is fully
 * captured by the `referrals` row anyway. `mic_ref` itself is functional —
 * the visitor clicked a referral link precisely so their friend gets credit.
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

const log = logger.child({ module: "referral.landing" });

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ code: string }> },
) {
  const { code } = await ctx.params;
  const res = NextResponse.redirect(new URL("/signup", req.url));
  // Referral URLs are per-person share links — never search results. Google
  // can index a redirect's source URL when it treats the hop as significant,
  // so mark it explicitly.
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
      // Anonymous — the visitor has no account yet; the code alone is enough
      // to measure link → signup conversion against referral_created.
      track(env, "referral_link_visited", { metadata: { code: upper } });
    }
  } catch (err) {
    log.warn("referral_landing_failed", { err });
  }

  return res;
}
