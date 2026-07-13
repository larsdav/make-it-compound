/**
 * GET /api/coach/referrals — the coach's referral code + stats
 * (coach-refers-coach loop, 2026-07-09). REST mirror of the
 * /coach/settings?tab=refer card so the mobile coach settings screen can
 * render the same share surface — both call
 * `lib/coach/referrals.getCoachReferralStats` (shape mirrors the consumer
 * GET /api/referrals).
 *
 * Gate: profiles.role must be 'coach' or 'admin' (same pattern as
 * GET /api/coach/clients) — the share surface is coach-own data, never
 * client data.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getCoachReferralStats } from "@/lib/coach/referrals";
import { SITE_URL } from "@/lib/constants";
import { unauthorized, forbidden, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import type { CoachReferralsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.referrals" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const profile = await env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string }>();
    if (profile?.role !== "coach" && profile?.role !== "admin") {
      return forbidden();
    }

    const stats = await getCoachReferralStats(env, user.id);
    const body = {
      code:             stats.code,
      url:              `${SITE_URL}/r/coach/${stats.code}`,
      totalCount:       stats.totalCount,
      pendingCount:     stats.pendingCount,
      rewardedCount:    stats.rewardedCount,
      rewardedThisYear: stats.rewardedThisYear,
      cap:              stats.cap,
    } satisfies CoachReferralsResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("coach_referral_stats_failed", { userId: user.id, err });
    return serverError();
  }
}
