/**
 * Referral program (growth plan WS-9; D2 decided 2026-07-07).
 *
 * Give-a-month-get-a-month: when a referred signup makes their FIRST PAID
 * charge, both sides get one free billing cycle via a one-time Paddle
 * discount (annual side = prorated 1/12 off the next renewal). The flow:
 *
 *   1. /app/settings/refer → ensureReferralCode() → share https://…/r/<code>
 *   2. /r/[code] validates the code, sets the HttpOnly `mic_ref` cookie (and
 *      seeds first-touch attribution), redirects to /signup.
 *   3. completePostAuth, on FIRST profile creation, consumes the cookie via
 *      recordPendingReferral() → `referrals` row (status pending; one row per
 *      referee EVER — UNIQUE referee_user_id).
 *   4. The Paddle webhook calls grantReferralRewardIfEligible() when the
 *      referee's subscription turns paid-active. Idempotent: only a `pending`
 *      row transitions; renewals re-calling it are no-ops.
 *
 * Caps & guards: REFERRAL_ANNUAL_CAP rewarded rows per referrer per rolling
 * year (enforced INSIDE the claim UPDATE, so concurrent grants can't overshoot;
 * over-cap referrals are stamped `capped`, never rewarded later);
 * self-referral blocked at stamp time; the reward NEVER fires on trial start
 * (the local card-free trial writes no Paddle events at all). Discount
 * application goes through the billing-provider abstraction
 * (provider.applyReferralDiscount) — the webhook remains the only writer of
 * `subscriptions` rows; a discount is provider-side state. The provider holds
 * ONE discount slot per subscription and NEVER overwrites an occupied one
 * (that would destroy a checkout promo or an earlier unused reward) — a
 * skipped or failed side is recorded in `*_discount_applied`, the user copy
 * says the truth, and a provider FAILURE alerts the admin (claim-first means
 * nothing ever retries it).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { notify } from "@/lib/notifications";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "referrals" });

export const REFERRAL_COOKIE = "mic_ref";
export const REFERRAL_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 90; // 90 days
export const REFERRAL_ANNUAL_CAP = 12;

/** Unambiguous alphabet (no 0/O/1/I/L) — codes are read aloud and retyped. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export function isValidReferralCodeFormat(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  for (const ch of code) {
    if (!CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

function generateCode(): string {
  const buf = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[buf[i]! % CODE_ALPHABET.length];
  return code;
}

/** Get-or-create the caller's shareable code. Collision-retried; throws only
 *  if D1 is down (callers surface a retry). */
export async function ensureReferralCode(
  env: Pick<CompoundEnv, "DB_CORE">,
  userId: string,
): Promise<string> {
  const existing = await env.DB_CORE
    .prepare(`SELECT code FROM referral_codes WHERE user_id = ? LIMIT 1`)
    .bind(userId)
    .first<{ code: string }>();
  if (existing) return existing.code;

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCode();
    try {
      await env.DB_CORE
        .prepare(`INSERT INTO referral_codes (user_id, code) VALUES (?, ?)`)
        .bind(userId, code)
        .run();
      return code;
    } catch {
      // UNIQUE collision on code (or a concurrent insert for this user) —
      // re-read then retry with a fresh code.
      const raced = await env.DB_CORE
        .prepare(`SELECT code FROM referral_codes WHERE user_id = ? LIMIT 1`)
        .bind(userId)
        .first<{ code: string }>();
      if (raced) return raced.code;
    }
  }
  throw new Error("referral_code_generation_failed");
}

/** Resolve a code to its owner. Null for unknown/malformed codes. */
export async function getReferrerByCode(
  env: Pick<CompoundEnv, "DB_CORE">,
  code: string,
): Promise<string | null> {
  if (!isValidReferralCodeFormat(code)) return null;
  const row = await env.DB_CORE
    .prepare(`SELECT user_id FROM referral_codes WHERE code = ? LIMIT 1`)
    .bind(code)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/**
 * Stamp a pending referral at the referee's FIRST profile creation.
 * Best-effort by contract (never breaks a login); self-referrals and unknown
 * codes are silently dropped; UNIQUE(referee_user_id) makes re-stamps no-ops.
 */
export async function recordPendingReferral(
  env: CompoundEnv,
  input: { code: string; refereeUserId: string },
): Promise<void> {
  try {
    const referrerId = await getReferrerByCode(env, input.code.toUpperCase());
    if (!referrerId || referrerId === input.refereeUserId) return;

    const res = await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO referrals (id, referrer_user_id, referee_user_id, code)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), referrerId, input.refereeUserId, input.code.toUpperCase())
      .run();
    if ((res.meta?.changes ?? 0) > 0) {
      track(env, "referral_created", { userId: referrerId });
    }
  } catch (err) {
    log.warn("record_pending_referral_failed", { err });
  }
}

export interface ReferralStats {
  code: string;
  pendingCount: number;
  rewardedCount: number;
  /** Rewarded in the last rolling year — what counts against the cap. */
  rewardedThisYear: number;
  cap: number;
}

export async function getReferralStats(
  env: Pick<CompoundEnv, "DB_CORE">,
  userId: string,
): Promise<ReferralStats> {
  const code = await ensureReferralCode(env, userId);
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const row = await env.DB_CORE
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END)  AS pending,
         SUM(CASE WHEN status = 'rewarded' THEN 1 ELSE 0 END) AS rewarded,
         SUM(CASE WHEN status = 'rewarded' AND rewarded_at >= ? THEN 1 ELSE 0 END) AS rewarded_year
       FROM referrals WHERE referrer_user_id = ?`,
    )
    .bind(yearAgo, userId)
    .first<{ pending: number | null; rewarded: number | null; rewarded_year: number | null }>();
  return {
    code,
    pendingCount:     row?.pending ?? 0,
    rewardedCount:    row?.rewarded ?? 0,
    rewardedThisYear: row?.rewarded_year ?? 0,
    cap:              REFERRAL_ANNUAL_CAP,
  };
}

/**
 * Best-effort referral code for the celebratory email surfaces (win-of-week,
 * monthly report). Mirrors the eligibility the share surface already
 * enforces: /app/settings/refer sits behind the consumer subscription gate,
 * so the email block renders only for a user holding their OWN
 * active/trialing consumer subscription — the same `status IN
 * ('active','trialing')` arm the engagement producers scan on
 * (ENGAGEMENT_ELIGIBLE_SQL), re-checked at send time because a fanout message
 * can be consumed after a cancellation. The code comes from
 * ensureReferralCode (the ONLY code-generation path). Returns null for
 * ineligible users or on ANY error — callers MUST render the email exactly as
 * before when null; this can never block or fail a send.
 */
export async function getReferralCodeForEmail(
  env: Pick<CompoundEnv, "DB_CORE">,
  userId: string,
): Promise<string | null> {
  try {
    const sub = await env.DB_CORE
      .prepare(
        `SELECT 1 AS eligible FROM subscriptions
         WHERE user_id = ? AND status IN ('active','trialing') LIMIT 1`,
      )
      .bind(userId)
      .first<{ eligible: number }>();
    if (!sub) return null;
    return (await ensureReferralCode(env, userId)) || null;
  } catch (err) {
    log.warn("referral_email_code_failed", { userId, err });
    return null;
  }
}

/**
 * Per-side result of a discount attempt. `applied` is the only value that
 * writes `*_discount_applied = 1`; the rest are honest misses:
 * `no_paid_sub` (no live paid Paddle sub to attach to), `existing_discount`
 * (the sub's single provider discount slot is occupied — never overwritten),
 * `provider_error` (the provider call threw — admin-alerted, since claim-first
 * means nothing retries it).
 */
export type ReferralDiscountOutcome =
  | "applied"
  | "no_paid_sub"
  | "existing_discount"
  | "provider_error";

/**
 * Grant the give-a-month reward once the referee's subscription is PAID.
 * Called from the Paddle webhook (consumer subscription turning active and on
 * successful payments) — idempotent: only a `pending` row transitions.
 *
 * The referee side always gets the discount (they hold the live Paddle sub
 * that just paid). The referrer side is applied only when they have an
 * active, paid Paddle sub at grant time (a local-trial or lapsed referrer
 * simply misses that side — recorded in referrer_discount_applied). Over-cap
 * referrals are stamped `capped` with no discounts, kept for audit — the cap
 * is enforced inside the claim UPDATE itself, so two referees converting
 * concurrently can't push the referrer past it.
 */
export async function grantReferralRewardIfEligible(
  env: CompoundEnv,
  refereeUserId: string,
): Promise<void> {
  try {
    const referral = await env.DB_CORE
      .prepare(
        `SELECT id, referrer_user_id, code FROM referrals
         WHERE referee_user_id = ? AND status = 'pending' LIMIT 1`,
      )
      .bind(refereeUserId)
      .first<{ id: string; referrer_user_id: string; code: string }>();
    if (!referral) return;

    // CLAIM the row (pending → rewarded) with the rolling-year cap enforced
    // INSIDE the same UPDATE — one atomic write covers both races: concurrent
    // deliveries for this referee (the loser sees changes = 0, row no longer
    // pending) and two different referees converting at once (the subquery
    // blocks the claim that would overshoot the cap).
    const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
    const claim = await env.DB_CORE
      .prepare(
        `UPDATE referrals SET status = 'rewarded',
           rewarded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND status = 'pending'
           AND (SELECT COUNT(*) FROM referrals
                WHERE referrer_user_id = ? AND status = 'rewarded' AND rewarded_at >= ?) < ?`,
      )
      .bind(referral.id, referral.referrer_user_id, yearAgo, REFERRAL_ANNUAL_CAP)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) {
      // Either a duplicate delivery already claimed it (row no longer pending
      // — nothing to do) or the cap blocked the claim (row still pending —
      // stamp `capped`, kept for audit, never rewarded later).
      const capped = await env.DB_CORE
        .prepare(`UPDATE referrals SET status = 'capped' WHERE id = ? AND status = 'pending'`)
        .bind(referral.id)
        .run();
      if ((capped.meta?.changes ?? 0) > 0) log.info("referral_capped", { referralId: referral.id });
      return;
    }

    const [refereeSub, referrerSub] = await Promise.all([
      loadPaidSub(env, refereeUserId),
      loadPaidSub(env, referral.referrer_user_id),
    ]);

    const { getBillingProvider } = await import("@/lib/billing");
    const provider = getBillingProvider();

    const applyTo = async (
      side: "referee" | "referrer",
      sub: { ref: string; plan: "monthly" | "annual" } | null,
    ): Promise<ReferralDiscountOutcome> => {
      if (!sub) return "no_paid_sub";
      try {
        const res = await provider.applyReferralDiscount(sub.ref, sub.plan);
        if (res.applied) return "applied";
        // The sub's single discount slot is occupied (a checkout promo or an
        // earlier unused reward) — the provider skips rather than overwrites.
        log.warn("referral_discount_skipped_existing", { referralId: referral.id, side });
        return "existing_discount";
      } catch (err) {
        log.error("referral_discount_failed", { referralId: referral.id, side, err });
        await notifyAdminOfReferralDiscountFailure(env, {
          program: "consumer", referralId: referral.id, side, subscriptionRef: sub.ref,
        });
        return "provider_error";
      }
    };

    const refereeOutcome  = await applyTo("referee", refereeSub);
    const referrerOutcome = await applyTo("referrer", referrerSub);

    await env.DB_CORE
      .prepare(
        `UPDATE referrals SET referee_discount_applied = ?, referrer_discount_applied = ?
         WHERE id = ?`,
      )
      .bind(refereeOutcome === "applied" ? 1 : 0, referrerOutcome === "applied" ? 1 : 0, referral.id)
      .run();

    // Bell + push both sides (type `system` + subtype — no CHECK migration
    // needed; the milestones pref does NOT gate these: they're billing-ish).
    // Copy tells the truth per outcome: a free cycle is only promised when the
    // discount is actually attached, and an annual plan's reward is the
    // prorated 1/12 of the next renewal, never "a free billing cycle".
    const referrerBody =
      referrerOutcome === "applied"
        ? referrerSub!.plan === "annual"
          ? "Someone you referred became a paying member — one month's value is coming off your next annual renewal."
          : "Someone you referred became a paying member — your next billing cycle is on us."
        : referrerOutcome === "existing_discount"
          ? "Someone you referred became a paying member! Your subscription already carries a discount, so this reward couldn't be stacked on top of it."
          : referrerOutcome === "provider_error"
            ? "Someone you referred became a paying member! We hit a snag applying your free month — our team is on it."
            : "Someone you referred became a paying member! Your free month applies once you're on an active paid plan.";
    await notify({
      userId:    referral.referrer_user_id,
      type:      "system",
      title:     "Your referral just paid off 🎉",
      body:      referrerBody,
      actionUrl: "/app/settings/refer",
      metadata:  { subtype: "referral_reward", referral_id: referral.id },
      dedupeId:  `referral-reward-${referral.id}-referrer`,
    }, env).catch(() => null);

    const refereeAnnual = refereeOutcome === "applied" && refereeSub!.plan === "annual";
    const refereeBody =
      refereeOutcome === "applied"
        ? refereeAnnual
          ? "You joined through a friend's link, so one month's value is coming off your next annual renewal. It'll show on that invoice automatically."
          : "You joined through a friend's link, so your next billing cycle is on us. It'll show on your upcoming invoice automatically."
        : refereeOutcome === "existing_discount"
          ? "You joined through a friend's link! Your subscription already carries a discount, so we've kept that one in place — the referral reward can't be stacked on top of it."
          : "You joined through a friend's link! We hit a snag applying your welcome reward — our team is on it.";
    await notify({
      userId:    refereeUserId,
      type:      "system",
      title: refereeOutcome === "applied"
        ? (refereeAnnual ? "Welcome gift: a free month 🎉" : "Welcome gift: a free billing cycle 🎉")
        : "Thanks for joining through a friend 🎉",
      body:      refereeBody,
      actionUrl: "/app/settings/billing",
      metadata:  { subtype: "referral_reward", referral_id: referral.id },
      dedupeId:  `referral-reward-${referral.id}-referee`,
    }, env).catch(() => null);

    const { auditAction } = await import("@/lib/audit");
    void auditAction({
      userId:       referral.referrer_user_id,
      action:       "referral.rewarded",
      resourceType: "referral",
      resourceId:   referral.id,
      success:      true,
      metadata:     { refereeOutcome, referrerOutcome },
    });
    track(env, "referral_rewarded", { userId: referral.referrer_user_id });
    log.info("referral_rewarded", { referralId: referral.id, refereeOutcome, referrerOutcome });
  } catch (err) {
    log.error("grant_referral_failed", { refereeUserId, err });
  }
}

/**
 * In-app alert to the platform admin when a referral discount FAILS at the
 * billing provider: the referral row is already claimed `rewarded`
 * (claim-first) and the grant never throws, so no retry will ever run — the
 * fix is a manual discount in the provider dashboard, and the failed side is
 * findable via `*_discount_applied = 0` on a `rewarded` row. Shared by the
 * consumer and coach arms. Resolves the single admin by role (profiles has no
 * email column — same pattern as the webhook's admin-churn notify).
 * Best-effort: never throws.
 */
export async function notifyAdminOfReferralDiscountFailure(
  env: CompoundEnv,
  opts: {
    program: "consumer" | "coach";
    referralId: string;
    side: "referee" | "referrer";
    subscriptionRef: string;
  },
): Promise<void> {
  try {
    const admin = await env.DB_CORE
      .prepare(`SELECT id FROM profiles WHERE role = 'admin' LIMIT 1`)
      .first<{ id: string }>();
    if (!admin?.id) return;
    await notify({
      userId:    admin.id,
      type:      "system",
      title:     "Referral discount failed to apply",
      body:      `A ${opts.program} referral's ${opts.side}-side discount failed at the billing provider and will NOT retry — apply it manually (subscription ${opts.subscriptionRef}).`,
      actionUrl: "/admin",
      dedupeId:  `referral-discount-failed-${opts.program}-${opts.referralId}-${opts.side}`,
      metadata: {
        subtype:     "referral_discount_failed",
        program:     opts.program,
        referral_id: opts.referralId,
        side:        opts.side,
        billing_subscription_ref: opts.subscriptionRef,
      },
    }, env);
  } catch (err) {
    log.error("referral_discount_failure_alert_failed", { err });
  }
}

async function loadPaidSub(
  env: Pick<CompoundEnv, "DB_CORE">,
  userId: string,
): Promise<{ ref: string; plan: "monthly" | "annual" } | null> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT billing_subscription_ref, plan, status FROM subscriptions
       WHERE user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ billing_subscription_ref: string | null; plan: string; status: string }>();
  if (!row?.billing_subscription_ref) return null;
  if (row.status !== "active" && row.status !== "trialing") return null;
  if (row.plan !== "monthly" && row.plan !== "annual") return null;
  return { ref: row.billing_subscription_ref, plan: row.plan };
}
