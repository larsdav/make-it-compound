/**
 * Coach-refers-coach referral loop — the B2B twin of the consumer program in
 * lib/referrals.ts (growth WS-9; coach arm added 2026-07-09).
 *
 * Give-a-month-get-a-month: when a coach referred by another coach starts a
 * PAID coach subscription (never at trial start; coach trials run entirely
 * through Paddle with the card up front), BOTH coaches get one free month via
 * a one-time 100% Paddle discount on the next billing period — coach plans
 * are monthly-only (lib/coach/plans.ts), so `provider.applyReferralDiscount`
 * is always called with plan "monthly". The flow:
 *
 *   1. /coach/settings?tab=refer → getCoachReferralStats() → share
 *      https://…/r/coach/<code> (the code comes from ensureReferralCode — the
 *      SAME referral_codes row the consumer link uses; one code per user).
 *   2. /r/coach/[code] validates the code, sets the shared HttpOnly `mic_ref`
 *      cookie, and redirects to /coaches/apply (the consumer landing redirects
 *      to /signup — the CONVERSION decides which program a click feeds).
 *   3. submitCoachApplyForm, on a FRESH application (new coach_profiles row
 *      only), consumes the cookie via recordPendingCoachReferral() →
 *      `coach_referrals` row (status pending; one row per referred coach EVER
 *      — UNIQUE referee_user_id). Self-referral and codes not owned by an
 *      approved coach are silently dropped; an existing coach/applicant never
 *      stamps (the caller only stamps fresh inserts, and the referee-side
 *      approved-coach guard here is defense-in-depth).
 *   4. The attribution needs no extra plumbing to survive approve →
 *      /coach/onboarding → Paddle checkout: the row keys on the referee's
 *      user id, which IS coach_subscriptions.coach_id.
 *   5. The Paddle webhook's coach-subscription upsert calls
 *      grantCoachReferralRewardIfEligible() whenever status lands `active`.
 *      Idempotent: only a `pending` row transitions (claim-first), so
 *      renewals/updates and duplicate deliveries are no-ops.
 *
 * Caps & guards mirror the consumer program: COACH_REFERRAL_ANNUAL_CAP
 * rewarded rows per referrer per rolling year (enforced INSIDE the claim
 * UPDATE — concurrent grants can't overshoot; over-cap → `capped`, never
 * rewarded later); the reward NEVER fires on trial start. Discounts go
 * through the billing-provider abstraction (provider.applyReferralDiscount is
 * subscription-generic — a Paddle discount attaches to any subscription) —
 * the webhook remains the only writer of `coach_subscriptions` rows; a
 * discount is provider-side state. The provider holds ONE discount slot per
 * subscription and never overwrites an occupied one — a skipped/failed side
 * is recorded in `*_discount_applied` plus a `*_discount_outcome` reason
 * (0136), the notification copy says the truth, and a provider FAILURE
 * alerts the admin (never auto-retried). A DEFERRABLE referrer side
 * (no_paid_sub / existing_discount) is NOT forfeited — see
 * applyDeferredCoachReferrerRewards. NOTE: the 100% discount applies to the
 * whole next invoice, which for a coach carrying sponsored-seat OVERAGE also
 * comps that month's overage quantity — documented + accepted for v1
 * (specs/subscriptions-and-billing.md §Referral program).
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  ensureReferralCode,
  getReferrerByCode,
  notifyAdminOfReferralDiscountFailure,
  type ReferralDiscountOutcome,
} from "@/lib/referrals";
import { notify } from "@/lib/notifications";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.referrals" });

/** Reward-months per referring coach per rolling year (mirrors the consumer
 *  REFERRAL_ANNUAL_CAP). */
export const COACH_REFERRAL_ANNUAL_CAP = 12;

/**
 * Stamp a pending coach referral at the referee's coach-application
 * submission (the caller — submitCoachApplyForm — only calls this on a FRESH
 * coach_profiles insert). Best-effort by contract (never breaks an
 * application). Silently dropped: unknown/malformed codes, self-referrals,
 * codes whose owner is not an approved coach (a consumer's code clicked into
 * the coach funnel earns no coach reward), and referees who already hold an
 * approved coach profile (defense-in-depth — the caller ordering already
 * prevents this). UNIQUE(referee_user_id) makes re-stamps no-ops.
 */
export async function recordPendingCoachReferral(
  env: CompoundEnv,
  input: { code: string; refereeUserId: string },
): Promise<void> {
  try {
    const referrerId = await getReferrerByCode(env, input.code.toUpperCase());
    if (!referrerId || referrerId === input.refereeUserId) return;

    // The referrer must be an APPROVED coach — the coach program only ever
    // pays out coach-side rewards, so a non-coach referrer would create a row
    // that can never fully reward. (Their click still counts for the CONSUMER
    // program if the visitor signs up as a consumer instead.)
    const referrerCoach = await env.DB_CORE
      .prepare(
        `SELECT 1 AS ok FROM coach_profiles
         WHERE id = ? AND application_status = 'approved' LIMIT 1`,
      )
      .bind(referrerId)
      .first<{ ok: number }>();
    if (!referrerCoach) return;

    // Existing-coach referral blocked: someone who is already an approved
    // coach can't be "referred" into the program they're in.
    const refereeCoach = await env.DB_CORE
      .prepare(
        `SELECT 1 AS ok FROM coach_profiles
         WHERE id = ? AND application_status = 'approved' LIMIT 1`,
      )
      .bind(input.refereeUserId)
      .first<{ ok: number }>();
    if (refereeCoach) return;

    const res = await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO coach_referrals (id, referrer_user_id, referee_user_id, code)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), referrerId, input.refereeUserId, input.code.toUpperCase())
      .run();
    if ((res.meta?.changes ?? 0) > 0) {
      track(env, "referral_created", {
        userId:   referrerId,
        coachId:  referrerId,
        metadata: { audience: "coach" },
      });
    }
  } catch (err) {
    log.warn("record_pending_coach_referral_failed", { err });
  }
}

export interface CoachReferralStats {
  code: string;
  /** ALL referred coaches ever (pending + rewarded + capped) — cumulative,
   *  so a conversion never makes a tile count drop (mirrors ReferralStats). */
  totalCount: number;
  pendingCount: number;
  rewardedCount: number;
  /** Rewarded in the last rolling year — what counts against the cap. */
  rewardedThisYear: number;
  cap: number;
}

export async function getCoachReferralStats(
  env: Pick<CompoundEnv, "DB_CORE">,
  coachId: string,
): Promise<CoachReferralStats> {
  // ensureReferralCode is the SOLE code-generation path for both programs —
  // never mint a second, coach-only code space.
  const code = await ensureReferralCode(env, coachId);
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const row = await env.DB_CORE
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END)  AS pending,
         SUM(CASE WHEN status = 'rewarded' THEN 1 ELSE 0 END) AS rewarded,
         SUM(CASE WHEN status = 'rewarded' AND rewarded_at >= ? THEN 1 ELSE 0 END) AS rewarded_year
       FROM coach_referrals WHERE referrer_user_id = ?`,
    )
    .bind(yearAgo, coachId)
    .first<{ total: number | null; pending: number | null; rewarded: number | null; rewarded_year: number | null }>();
  return {
    code,
    totalCount:       row?.total ?? 0,
    pendingCount:     row?.pending ?? 0,
    rewardedCount:    row?.rewarded ?? 0,
    rewardedThisYear: row?.rewarded_year ?? 0,
    cap:              COACH_REFERRAL_ANNUAL_CAP,
  };
}

/**
 * Grant the give-a-month reward once the referred coach's subscription is
 * PAID. Called from the Paddle webhook (coach subscription landing `active`)
 * — idempotent: only a `pending` row transitions (claim-first, so concurrent
 * deliveries lose on changes=0), renewals re-calling it are no-ops, and it
 * NEVER fires while the referee is still trialing (the webhook arm only calls
 * on status 'active'). Never throws.
 *
 * The referee side gets the discount off their live coach sub (the one that
 * just paid). The referrer side is applied only when they hold an active
 * coach sub at grant time (a lapsed referrer simply misses that side —
 * recorded in referrer_discount_applied). Over-cap referrals are stamped
 * `capped` with no discounts, kept for audit.
 */
export async function grantCoachReferralRewardIfEligible(
  env: CompoundEnv,
  refereeCoachId: string,
): Promise<void> {
  try {
    const referral = await env.DB_CORE
      .prepare(
        `SELECT id, referrer_user_id, code FROM coach_referrals
         WHERE referee_user_id = ? AND status = 'pending' LIMIT 1`,
      )
      .bind(refereeCoachId)
      .first<{ id: string; referrer_user_id: string; code: string }>();
    if (!referral) return;

    // CLAIM the row (pending → rewarded) with the rolling-year cap enforced
    // INSIDE the same UPDATE — one atomic write covers both races: concurrent
    // deliveries for this referee (loser sees changes = 0, row no longer
    // pending) and two different referred coaches converting at once (the
    // subquery blocks the claim that would overshoot the cap).
    const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
    const claim = await env.DB_CORE
      .prepare(
        `UPDATE coach_referrals SET status = 'rewarded',
           rewarded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND status = 'pending'
           AND (SELECT COUNT(*) FROM coach_referrals
                WHERE referrer_user_id = ? AND status = 'rewarded' AND rewarded_at >= ?) < ?`,
      )
      .bind(referral.id, referral.referrer_user_id, yearAgo, COACH_REFERRAL_ANNUAL_CAP)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) {
      // Duplicate delivery already claimed it (row no longer pending) or the
      // cap blocked the claim (row still pending — stamp `capped` for audit).
      const capped = await env.DB_CORE
        .prepare(`UPDATE coach_referrals SET status = 'capped' WHERE id = ? AND status = 'pending'`)
        .bind(referral.id)
        .run();
      if ((capped.meta?.changes ?? 0) > 0) log.info("coach_referral_capped", { referralId: referral.id });
      return;
    }

    const [refereeSub, referrerSub] = await Promise.all([
      loadPaidCoachSub(env, refereeCoachId),
      loadPaidCoachSub(env, referral.referrer_user_id),
    ]);

    const { getBillingProvider } = await import("@/lib/billing");
    const provider = getBillingProvider();

    // Coach plans are monthly-only, so both sides take the "monthly" (100%
    // off next billing period) shape of the subscription-generic discount.
    const applyTo = async (
      side: "referee" | "referrer",
      sub: { ref: string } | null,
    ): Promise<ReferralDiscountOutcome> => {
      if (!sub) return "no_paid_sub";
      try {
        const res = await provider.applyReferralDiscount(sub.ref, "monthly");
        if (res.applied) return "applied";
        // Single provider discount slot occupied — skipped, never overwritten.
        log.warn("coach_referral_discount_skipped_existing", { referralId: referral.id, side });
        return "existing_discount";
      } catch (err) {
        log.error("coach_referral_discount_failed", { referralId: referral.id, side, err });
        await notifyAdminOfReferralDiscountFailure(env, {
          program: "coach", referralId: referral.id, side, subscriptionRef: sub.ref,
        });
        return "provider_error";
      }
    };

    const refereeOutcome  = await applyTo("referee", refereeSub);
    const referrerOutcome = await applyTo("referrer", referrerSub);

    // Persist WHY alongside the applied flags (0136) — the webhook's
    // deferred-reward pass re-applies deferrable referrer sides later.
    await env.DB_CORE
      .prepare(
        `UPDATE coach_referrals SET referee_discount_applied = ?, referrer_discount_applied = ?,
           referee_discount_outcome = ?, referrer_discount_outcome = ?
         WHERE id = ?`,
      )
      .bind(
        refereeOutcome === "applied" ? 1 : 0,
        referrerOutcome === "applied" ? 1 : 0,
        refereeOutcome,
        referrerOutcome,
        referral.id,
      )
      .run();

    // Bell + push both sides (type `system` + subtype — same shape as the
    // consumer reward; billing-ish, so NOT gated by the milestones pref).
    // Copy tells the truth per outcome — a free month is only promised when
    // the discount is actually attached.
    const referrerBody =
      referrerOutcome === "applied"
        ? "A coach you referred is now on a paid plan — your next month of Compound for Coaches is on us."
        : referrerOutcome === "existing_discount"
          ? "A coach you referred is now on a paid plan! Your subscription already carries a discount, so your reward will be applied automatically once that one wraps up."
          : referrerOutcome === "provider_error"
            ? "A coach you referred is now on a paid plan! We hit a snag applying your free month — our team is on it."
            : "A coach you referred is now on a paid plan! Your free month will be applied automatically once you're on an active coach plan.";
    await notify({
      userId:    referral.referrer_user_id,
      type:      "system",
      title:     "Your coach referral just paid off 🎉",
      body:      referrerBody,
      actionUrl: "/coach/settings?tab=refer",
      metadata:  { subtype: "coach_referral_reward", referral_id: referral.id },
      dedupeId:  `coach-referral-reward-${referral.id}-referrer`,
    }, env).catch(() => null);

    const refereeBody =
      refereeOutcome === "applied"
        ? "You joined through another coach's link, so your next month of Compound for Coaches is on us. It'll show on your upcoming invoice automatically."
        : refereeOutcome === "existing_discount"
          ? "You joined through another coach's link! Your subscription already carries a discount, so we've kept that one in place — the referral reward can't be stacked on top of it."
          : "You joined through another coach's link! We hit a snag applying your welcome reward — our team is on it.";
    await notify({
      userId:    refereeCoachId,
      type:      "system",
      title: refereeOutcome === "applied"
        ? "Welcome gift: a free month 🎉"
        : "Thanks for joining through another coach 🎉",
      body:      refereeBody,
      actionUrl: "/coach/settings?tab=billing",
      metadata:  { subtype: "coach_referral_reward", referral_id: referral.id },
      dedupeId:  `coach-referral-reward-${referral.id}-referee`,
    }, env).catch(() => null);

    const { auditAction } = await import("@/lib/audit");
    void auditAction({
      userId:       referral.referrer_user_id,
      action:       "coach_referral.rewarded",
      resourceType: "coach_referral",
      resourceId:   referral.id,
      success:      true,
      metadata:     { refereeOutcome, referrerOutcome },
    });
    track(env, "referral_rewarded", {
      userId:   referral.referrer_user_id,
      coachId:  referral.referrer_user_id,
      metadata: { audience: "coach" },
    });
    log.info("coach_referral_rewarded", { referralId: referral.id, refereeOutcome, referrerOutcome });
  } catch (err) {
    log.error("grant_coach_referral_failed", { refereeCoachId, err });
  }
}

/**
 * Deferred referrer-reward application — the coach twin of
 * lib/referrals.applyDeferredReferrerRewards (see its docblock for the full
 * design: claim-first on a transient `deferred_claiming` outcome, one row per
 * event, existing_discount re-queues silently, provider_error stamps + admin
 * alert and never auto-retries, NULL pre-0136 outcomes never auto-retried).
 * Called from the Paddle webhook's coach-subscription upsert whenever status
 * lands `active`. Never throws.
 */
export async function applyDeferredCoachReferrerRewards(
  env: CompoundEnv,
  referrerCoachId: string,
): Promise<void> {
  try {
    const row = await env.DB_CORE
      .prepare(
        `SELECT id FROM coach_referrals
         WHERE referrer_user_id = ? AND status = 'rewarded'
           AND referrer_discount_applied = 0
           AND referrer_discount_outcome IN ('no_paid_sub','existing_discount')
         ORDER BY rewarded_at ASC LIMIT 1`,
      )
      .bind(referrerCoachId)
      .first<{ id: string }>();
    if (!row) return;

    const sub = await loadPaidCoachSub(env, referrerCoachId);
    if (!sub) return;

    const claim = await env.DB_CORE
      .prepare(
        `UPDATE coach_referrals SET referrer_discount_outcome = 'deferred_claiming'
         WHERE id = ? AND referrer_discount_applied = 0
           AND referrer_discount_outcome IN ('no_paid_sub','existing_discount')`,
      )
      .bind(row.id)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) return;

    const setOutcome = (outcome: ReferralDiscountOutcome, applied: boolean) =>
      env.DB_CORE
        .prepare(
          `UPDATE coach_referrals SET referrer_discount_applied = ?, referrer_discount_outcome = ?
           WHERE id = ?`,
        )
        .bind(applied ? 1 : 0, outcome, row.id)
        .run();

    const { getBillingProvider } = await import("@/lib/billing");
    const provider = getBillingProvider();
    try {
      // Coach plans are monthly-only — same shape as the grant.
      const res = await provider.applyReferralDiscount(sub.ref, "monthly");
      if (!res.applied) {
        await setOutcome("existing_discount", false);
        return;
      }
    } catch (err) {
      log.error("coach_referral_deferred_discount_failed", { referralId: row.id, err });
      await setOutcome("provider_error", false);
      await notifyAdminOfReferralDiscountFailure(env, {
        program: "coach", referralId: row.id, side: "referrer", subscriptionRef: sub.ref,
      });
      return;
    }
    await setOutcome("applied", true);

    await notify({
      userId:    referrerCoachId,
      type:      "system",
      title:     "Your coach referral reward is in 🎉",
      body:      "The free month you earned for referring a coach has been applied — your next month of Compound for Coaches is on us.",
      actionUrl: "/coach/settings?tab=refer",
      metadata:  { subtype: "coach_referral_reward", referral_id: row.id },
      dedupeId:  `coach-referral-reward-${row.id}-referrer-deferred`,
    }, env).catch(() => null);

    const { auditAction } = await import("@/lib/audit");
    void auditAction({
      userId:       referrerCoachId,
      action:       "coach_referral.deferred_reward_applied",
      resourceType: "coach_referral",
      resourceId:   row.id,
      success:      true,
    });
    log.info("coach_referral_deferred_reward_applied", { referralId: row.id });
  } catch (err) {
    log.error("apply_deferred_coach_referrer_rewards_failed", { referrerCoachId, err });
  }
}

async function loadPaidCoachSub(
  env: Pick<CompoundEnv, "DB_CORE">,
  coachId: string,
): Promise<{ ref: string } | null> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT billing_subscription_ref, status FROM coach_subscriptions
       WHERE coach_id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<{ billing_subscription_ref: string | null; status: string }>();
  if (!row?.billing_subscription_ref) return null;
  // Mirror the consumer loadPaidSub: `trialing` is accepted so a
  // still-trialing REFERRER's discount lands on their first paid period.
  if (row.status !== "active" && row.status !== "trialing") return null;
  return { ref: row.billing_subscription_ref };
}
