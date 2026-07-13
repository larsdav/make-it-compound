/**
 * GET /api/referrals — the caller's referral code + stats (growth WS-9).
 * REST mirror of the /app/settings/refer page's data so a mobile "Refer a
 * Friend" screen (native share sheet) can ship without server work — see
 * mobile/docs/session-handoff.md.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getReferralStats } from "@/lib/referrals";
import { SITE_URL } from "@/lib/constants";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.referrals" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const stats = await getReferralStats(env, user.id);
    return NextResponse.json({
      code:             stats.code,
      url:              `${SITE_URL}/r/${stats.code}`,
      totalCount:       stats.totalCount,
      pendingCount:     stats.pendingCount,
      rewardedCount:    stats.rewardedCount,
      rewardedThisYear: stats.rewardedThisYear,
      cap:              stats.cap,
    });
  } catch (err) {
    log.error("referral_stats_failed", { userId: user.id, err });
    return serverError();
  }
}
