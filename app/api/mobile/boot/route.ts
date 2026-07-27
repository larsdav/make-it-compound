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
 *
 * The single platform-admin (`ADMIN_EMAIL`) account always gets `gate: "allow"`
 * here, mirroring `middleware.ts`'s `isFounderAdmin` bypass for web. This is a
 * separate check from `resolvePlanTier`'s admin bypass below (planTier) — both
 * must be kept in sync (see specs/subscriptions-and-billing.md § Platform-admin
 * billing bypass).
 */

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getApiUser, getApiCallerSid } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ensureUserBootstrap } from "@/lib/auth/bootstrap";
import { getSubscription, setCachedGateRows } from "@/lib/subscription";
import { resolvePlanTier } from "@/lib/billing/tier";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import { gateForApp, sponsorshipCovers } from "@/schemas/domain/subscription";
import { countUnread } from "@/lib/notifications";
import { getStaleLegalDocs } from "@/lib/legal/reaccept";
import { unauthorized, serverError } from "@/lib/api-error";
import { isTransientD1Error } from "@/lib/db/session-db";
import { withRetry } from "@/lib/resilience";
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
  household_id:             string | null;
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

  // First-touch provisioning. The web magic-link callback (completePostAuth)
  // creates the profiles row + free-trial subscription, but mobile clients
  // authenticate directly against Supabase and never hit that callback — boot
  // is the only server touchpoint, so it must run the same bootstrap. MUST run
  // BEFORE recordSignIn below: active_sessions has a FK → profiles(id), so a
  // mobile-first signup with no profile row would fail the session insert with
  // FOREIGN KEY constraint failed (2026-06-17 incident). Awaited (not
  // best-effort) because the gate read + session insert depend on it.
  try {
    await ensureUserBootstrap(env, { id: user.id, email: user.email }, { seedDefaultsOnCreate: true });
  } catch (err) {
    log.error("bootstrap_failed", { userId: user.id, err });
  }

  // Native session bookkeeping. The web does both of these at the magic-link
  // callback (recordSignIn) + on every request in middleware
  // (refreshSessionActivity), but mobile auths client-side and /api/* is
  // excluded from the middleware matcher — so boot is the only place a native
  // session is mirrored + its activity advanced. Best-effort; started here so
  // it overlaps the fanout and awaited before responding so the Worker keeps
  // the writes.
  const activityStamp = (async () => {
    try {
      const h = await headers();
      const sid = await getApiCallerSid();
      const ip =
        h.get("cf-connecting-ip") ??
        h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
        null;
      const { recordSignIn, refreshSessionActivity } = await import("@/lib/sessions");

      // Mirror the native session into active_sessions so it shows up in (and
      // can be revoked from) Settings → Active Sessions. Idempotent upsert by
      // sid. The label comes from the X-Compound-Client header ("<platform>
      // <version>") the mobile client sends — the UA heuristic can't name an RN
      // app. Skipped without a sid (can't key the row).
      if (sid) {
        const platform = h.get("x-compound-client")?.split(" ")[0]?.toLowerCase();
        const deviceLabel =
          platform === "ios"     ? "Compound app on iOS"
          : platform === "android" ? "Compound app on Android"
          : "Compound mobile app";
        await recordSignIn(env.DB_CORE, {
          userId:      user.id,
          supabaseSid: sid,
          ip,
          userAgent:   h.get("user-agent"),
          deviceLabel,
        });
      }

      // Stamp profiles.last_active_at (throttled 60s/user); also refreshes the
      // active_sessions row above.
      await refreshSessionActivity(env.DB_CORE, { userId: user.id, supabaseSid: sid, ip, platform: "mobile" });
    } catch (err) {
      log.warn("activity_stamp_failed", { userId: user.id, err });
    }
  })();

  // Parallelise everything that doesn't depend on something else.
  let profile:      ProfileRow | null;
  let subscription: Awaited<ReturnType<typeof getSubscription>> | null;
  let coachSub:     CoachSubLite | null;
  let seatRow:      { status: string; ended_at: string | null } | null;

  // The unread badge count is cosmetic — never fail a cold start over it. Start
  // it in parallel with the gate-critical reads and swallow any error to 0, so
  // a transient D1 blip on notifications doesn't drop the user onto the boot
  // error screen. Awaited below after the critical fanout settles.
  const unreadPromise = countUnread(user.id).catch((err) => {
    log.warn("unread_count_failed", { userId: user.id, err });
    return 0;
  });

  try {
    // Gate-critical reads. D1 sheds requests under load with "D1 DB is
    // overloaded. Requests queued for too long." — a transient backpressure
    // rejection where nothing executed, so retry the read-only fanout with a
    // short jittered back-off rather than 500-ing the entire boot (these all
    // hit DB_CORE; one overloaded read previously failed the whole Promise.all).
    [profile, subscription, coachSub, seatRow] = await withRetry(
      () => Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT full_name, avatar_r2_key, onboarding_completed_at,
                    household_id, household_size, monthly_income_cents,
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
        // Coach-sponsored seat coverage (migration 0100) — mirrors the web
        // middleware's gate input so a sponsored client boots into the app.
        env.DB_CORE
          .prepare(
            "SELECT status, ended_at FROM sponsored_seats " +
            "WHERE client_user_id = ? ORDER BY started_at DESC LIMIT 1",
          )
          .bind(user.id)
          .first<{ status: string; ended_at: string | null }>(),
      ]),
      {
        maxAttempts: 3,
        baseDelayMs: 50,
        maxDelayMs:  1_000,
        isRetryable: isTransientD1Error,
        onRetry: (attempt, err) =>
          log.warn("fanout_retry", { userId: user.id, attempt, err }),
      },
    );
  } catch (err) {
    log.error("fanout_failed", { userId: user.id, err });
    return serverError();
  }

  const unread = await unreadPromise;

  const subForGate = subscription ? {
    status:        subscription.status,
    trial_ends_at: subscription.trial_ends_at,
  } : null;

  // Household bundling — a member rides on the OWNER's subscription. Without
  // this a covered member (who now has no own subscriptions row, since the
  // card-free local trial was removed 2026-06-24) would wrongly fail the gate
  // and see the start-trial paywall. Mirrors the web middleware's gate input.
  // Only for non-owner members (owner_id != self); one indexed read, members
  // only.
  //
  // Run alongside the sponsorship coach-name lookup below — both are
  // independent of one another and need only what's already known at this
  // point (profile.household_id / seatRow), so neither should block on the
  // other. The sponsorship lookup used to be deferred all the way to
  // response construction (after the resolvePlanTier + activityStamp awaits
  // further down); starting it here instead shaves that latency off a
  // sponsored client's boot.
  const [ownerRow, sponsorshipDetail] = await Promise.all([
    profile?.household_id
      ? env.DB_CORE
          .prepare(
            "SELECT s.status AS owner_status, s.trial_ends_at AS owner_trial, s.plan_tier AS owner_tier " +
            "FROM households h LEFT JOIN subscriptions s ON s.user_id = h.owner_id " +
            "WHERE h.id = ? AND h.owner_id != ? LIMIT 1",
          )
          .bind(profile.household_id, user.id)
          .first<{ owner_status: CoachSubLite["status"] | null; owner_trial: string | null; owner_tier: "base" | "plus" | null }>()
          .catch(() => null)
      : Promise.resolve(null),
    seatRow
      ? (async () => {
          const { getSponsorshipForClient } = await import("@/lib/coach/sponsorship");
          return getSponsorshipForClient(user.id).catch(() => null);
        })()
      : Promise.resolve(null),
  ]);

  let householdOwnerSub: { status: CoachSubLite["status"]; trial_ends_at: string | null; plan_tier?: "base" | "plus" } | null = null;
  let isHouseholdMember = false;
  if (ownerRow) {
    isHouseholdMember = true;
    // Member inherits the owner's tier (Plus flows to the partner) — also
    // feeds resolvePlanTier's prefetched-row fast path below, and the gate
    // cache warm, both of which need plan_tier alongside status.
    householdOwnerSub = ownerRow.owner_status
      ? { status: ownerRow.owner_status, trial_ends_at: ownerRow.owner_trial, plan_tier: ownerRow.owner_tier ?? "base" }
      : null;
  }

  const sponsorCovered    = seatRow ? sponsorshipCovers(seatRow) : false;
  const isSponsoredClient = !!seatRow;

  const subGate = gateForApp(subForGate, {
    coachSubscription: coachSub,
    householdOwnerSubscription: householdOwnerSub,
    isHouseholdMember,
    sponsorCovered,
    isSponsoredClient,
  });

  // Founder-admin bypass — mirrors middleware.ts's isFounderAdmin short-circuit
  // for the web app-route gate. Without this, mobile boot returns the raw
  // subGate verbatim and the admin's own (deliberately unpaid/cancelled)
  // subscriptions row walls the app behind the Paywall, even though the admin
  // is meant to have full access forever regardless of billing state.
  const isFounderAdmin = await isPlatformAdmin(user, env).catch(() => false);
  const gate = isFounderAdmin ? { allow: true as const } : subGate;
  const gateKind: "allow" | "redirect" =
    gate.allow ? "allow" : "redirect";

  // Warm the shared 5-min gate KV cache (sub-gate:<userId>) with the same
  // shape middleware.ts writes on a web cache-miss (setCachedGateRows,
  // lib/subscription.ts). Mobile-only users never touch the web middleware,
  // so without this their gate cache would sit permanently cold — every
  // other /api/* read that consults it (resolvePlanTier's own fast path
  // below on a future request, the coach directory's entitlement gate, etc.)
  // would always fall back to D1. Boot already paid for every one of these
  // reads this request, so writing them is free; fire-and-forget, never
  // blocks the response.
  void setCachedGateRows(env.KV_CACHE, user.id, {
    sub:               subscription,
    coachSub,
    householdOwnerSub,
    isHouseholdMember,
    sponsorCovered,
    isSponsoredClient,
  });

  // Resolved feature tier (Plus). Separate from the access gate; handles
  // household-member inheritance (own sub may be null/base while the owner is
  // Plus). Reuses the subscription + householdOwnerSub rows this request
  // already fetched (skips resolvePlanTier's own KV/D1 reads entirely); the
  // caller's verified email lets its platform-admin fallback skip its own D1
  // lookup too. Best-effort — never blocks the boot snapshot.
  const planTier = await resolvePlanTier(user.id, env, {
    ownSub:            subscription,
    householdOwnerSub,
    callerEmail:       user.email,
  }).catch(() => "base" as const);

  // Ensure the best-effort activity stamp completes within this invocation
  // (it has almost certainly already finished overlapping the fanout above).
  await activityStamp;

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
      // Store-billing branch key (0149, additive-optional for older builds):
      // 'apple' → mobile shows "Manage in App Store"; 'paddle' → web copy.
      billingProvider:     subscription.billing_provider ?? "paddle",
    } : null,
    planTier,
    // Coach-side billing state (null for non-coaches). The mobile coach
    // zone shows a lapsed/past-due banner from this — the server still
    // enforces invite limits regardless.
    coachSubscription: coachSub ? {
      status:      coachSub.status,
      trialEndsAt: coachSub.trial_ends_at,
    } : null,
    // Coach-sponsored seat coverage (2026-06-12). Optional field — older app
    // builds ignore it. Coach name resolved above (in parallel with the
    // household-owner read) only when a row exists.
    sponsorship: sponsorshipDetail
      ? { status: sponsorshipDetail.status, coachName: sponsorshipDetail.coachName, covering: sponsorshipDetail.covering }
      : null,
    // Household-bundle coverage (0149, additive-optional): purchase surfaces
    // (IAP PlanPicker) hide when the owner's sub covers this user, so a
    // bundled partner can't accidentally double-subscribe.
    householdCovered:
      householdOwnerSub != null &&
      (householdOwnerSub.status === "active" || householdOwnerSub.status === "trialing"),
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
