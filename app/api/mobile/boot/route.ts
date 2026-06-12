/**
 * GET /api/mobile/boot
 *
 * Single endpoint mobile calls on app launch / foreground to fetch
 * everything needed to render the first screen — saves a 4-5 round-trip
 * cold start and lets the client cache a coherent snapshot.
 *
 * Returns:
 *   {
 *     user:       { id, email },
 *     profile:    { fullName, avatarUrl, onboardingCompletedAt, ... } | null,
 *     subscription: {
 *       plan:    "free_trial" | "monthly" | "annual" | "legacy_free",
 *       status:  "trialing" | "active" | "past_due" | "cancelled" | "paused",
 *       trialEndsAt:           string | null,
 *       currentPeriodEndsAt:   string | null,
 *     } | null,
 *     gate:       "allow" | "redirect" | "block",   // result of gateForApp
 *     gateReason: string | null,                    // if redirect/block
 *     unreadCount: number,
 *     server: {
 *       time:     "2026-05-24T...",                 // for clock-drift detection
 *     },
 *   }
 *
 * Subscription gate is computed server-side using the same `gateForApp`
 * the middleware runs for the web. Mobile gets the same answer without
 * round-tripping through subscription tables itself.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getSubscription } from "@/lib/subscription";
import { gateForApp, sponsorshipCovers } from "@/schemas/domain/subscription";
import { countUnread } from "@/lib/notifications";
import { getStaleLegalDocs } from "@/lib/legal/reaccept";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.mobile.boot" });

interface CoachSubLite {
  status:         "trialing" | "active" | "past_due" | "cancelled" | "paused";
  trial_ends_at:  string | null;
}

interface ProfileRow {
  full_name:                string | null;
  avatar_r2_key:            string | null;
  onboarding_completed_at:  string | null;
  household_size:           number | null;
  monthly_income_cents:     number | null;
  terms_version:            string | null;
  privacy_version:          string | null;
  coach_agreement_version:  string | null;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Parallelise everything that doesn't depend on something else.
  let profile:      ProfileRow | null;
  let subscription: Awaited<ReturnType<typeof getSubscription>> | null;
  let coachSub:     CoachSubLite | null;
  let unread:       number;
  let seatRow:      { status: string; ended_at: string | null } | null;

  try {
    [profile, subscription, coachSub, unread, seatRow] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT full_name, avatar_r2_key, onboarding_completed_at,
                  household_size, monthly_income_cents,
                  terms_version, privacy_version, coach_agreement_version
           FROM profiles WHERE id = ? LIMIT 1`,
        )
        .bind(user.id)
        .first<ProfileRow>(),
      getSubscription(user.id),
      env.DB_CORE
        .prepare(
          // coach_subscriptions is keyed by coach_id (→ profiles.id), NOT
          // user_id — every other query in the app uses coach_id. user.id is
          // the coach's profile id here, so the bound value is unchanged.
          `SELECT status, trial_ends_at, current_period_ends_at
           FROM coach_subscriptions WHERE coach_id = ? LIMIT 1`,
        )
        .bind(user.id)
        .first<{ status: string; trial_ends_at: string | null; current_period_ends_at: string | null }>()
        .then((row) => row ? ({
          status:        row.status as CoachSubLite["status"],
          trial_ends_at: row.trial_ends_at,
        }) : null),
      countUnread(user.id),
      // Coach-sponsored seat coverage (migration 0100) — mirrors the web
      // middleware's gate input so a sponsored client boots into the app.
      env.DB_CORE
        .prepare(
          "SELECT status, ended_at FROM sponsored_seats " +
          "WHERE client_user_id = ? ORDER BY started_at DESC LIMIT 1",
        )
        .bind(user.id)
        .first<{ status: string; ended_at: string | null }>(),
    ]);
  } catch (err) {
    log.error("fanout_failed", { userId: user.id, err });
    return serverError();
  }

  const subForGate = subscription ? {
    status:        subscription.status,
    trial_ends_at: subscription.trial_ends_at,
  } : null;

  const gate = gateForApp(subForGate, {
    coachSubscription: coachSub,
    sponsorCovered:    seatRow ? sponsorshipCovers(seatRow) : false,
    isSponsoredClient: !!seatRow,
  });
  const gateKind: "allow" | "redirect" =
    gate.allow ? "allow" : "redirect";

  return NextResponse.json({
    user: {
      id:    user.id,
      email: user.email,
    },
    profile: profile ? {
      fullName:              profile.full_name,
      avatarUrl:             profile.avatar_r2_key ? `/api/r2/${profile.avatar_r2_key}` : null,
      onboardingCompletedAt: profile.onboarding_completed_at,
      householdSize:         profile.household_size,
      monthlyIncomeCents:    profile.monthly_income_cents,
    } : null,
    subscription: subscription ? {
      plan:                subscription.plan,
      status:              subscription.status,
      trialEndsAt:         subscription.trial_ends_at,
      currentPeriodEndsAt: subscription.current_period_ends_at,
    } : null,
    // Coach-side billing state (null for non-coaches). The mobile coach
    // zone shows a lapsed/past-due banner from this — the server still
    // enforces invite limits regardless.
    coachSubscription: coachSub ? {
      status:      coachSub.status,
      trialEndsAt: coachSub.trial_ends_at,
    } : null,
    // Coach-sponsored seat coverage (2026-06-12). Optional field — older
    // app builds ignore it. Coach name resolved lazily only when a row exists.
    sponsorship: seatRow
      ? await (async () => {
          const { getSponsorshipForClient } = await import("@/lib/coach/sponsorship");
          const s = await getSponsorshipForClient(user.id).catch(() => null);
          return s ? { status: s.status, coachName: s.coachName, covering: s.covering } : null;
        })()
      : null,
    gate:         gateKind,
    gateReason:   gate.allow ? null : gate.reason,
    gateRedirect: gate.allow ? null : gate.redirectTo,
    // Same staleness rule the web middleware's /app/legal/reaccept gate uses;
    // mobile blocks on this and accepts via POST /api/legal/reaccept.
    staleLegalDocs: profile
      ? getStaleLegalDocs({
          terms_version:           profile.terms_version,
          privacy_version:         profile.privacy_version,
          coach_agreement_version: profile.coach_agreement_version,
        })
      : [],
    unreadCount: unread,
    server: {
      time: new Date().toISOString(),
    },
  }, {
    headers: {
      // Even though `Cache-Control: private` would be technically OK,
      // this contains identity + subscription state — never let an
      // intermediary cache it.
      "Cache-Control": "no-store",
    },
  });
}
