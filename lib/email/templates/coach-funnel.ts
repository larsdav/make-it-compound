/**
 * Coach-funnel email bodies (three automated B2B flows to COACHES):
 *
 *   1. Onboarding drip (day 1/3/7 after the coach subscription row lands) —
 *      day 1 "invite your first client" (plan-aware sponsored-seat count),
 *      day 3 "make it yours" (default method for everyone; white-label
 *      branding paragraph only when the plan is Pro), day 7 a personal
 *      founder note offering a 15-minute walkthrough (reply-driven — the
 *      consumer sets `reply_to` to the admin address, same treatment as the
 *      activation-drip day 7).
 *   2. Approved-but-never-subscribed recovery (one email, once ever, ~3 days
 *      after approval) — "your spot is ready", Starter price + included
 *      seats derived from COACH_PLANS (single source of truth, never
 *      hard-coded here).
 *   3. Sponsored-seat utilization (monthly) — "you have N sponsored seats
 *      waiting", one per month max.
 *
 * These are COACH-facing (B2B) — the trademarked "Plan Ahead Method" MAY
 * appear (coach outreach is the one allowed surface) but is kept minimal:
 * one mention in the day-3 method list, nowhere else. Tone is peer-to-peer;
 * day 7 is founder-personal.
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail →
 * renderEmail cases "coach_onboarding" / "coach_plan_recovery" /
 * "coach_seat_utilization" in src/workers/queue-consumer.ts), which wraps
 * the returned body in its shared branded shell (`wrap`) and appends the
 * product_updates unsubscribe footer — so this module returns INNER html
 * only. Like activation-drip.ts it is plain table-safe HTML with the
 * email-palette hexes, and its only import is lib/coach/plans.ts (itself
 * deliberately dependency-free) so pulling it into the consumer worker
 * brings in nothing else. The producer crons (src/workers/cron/
 * coach-onboarding-drip.ts / coach-plan-recovery.ts /
 * coach-seat-utilization.ts) import the step/offset/subject constants from
 * here — single source of truth for each sequence's shape.
 */

import { COACH_PLAN_BY_KEY, type CoachPlan } from "@/lib/coach/plans";
import type { CoachSubscriptionPlan } from "@/lib/types/db";

const PRIMARY = "#0E5A41"; // brand evergreen (email-safe constant)
const BLACK   = "#11281F"; // primary text
const MUTED   = "#5B7567"; // secondary text

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/** Hidden preheader — the inbox preview line under the subject. */
function preheader(text: string): string {
  return `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(text)}</div>`;
}

function para(html: string): string {
  return `<p style="margin:0 0 16px;font-size:15px;color:${BLACK};line-height:1.65">${html}</p>`;
}

/** Email-safe CTA button (same table-cell pattern as the queue-consumer shell). */
function btn(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px"><tr><td bgcolor="${PRIMARY}" style="border-radius:12px"><a href="${href}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px">${label}</a></td></tr></table>`;
}

function teamSignoff(): string {
  return `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`;
}

/** Tolerant plan resolution — an unknown/legacy plan string renders the
 *  generic (numberless) copy instead of throwing a message into retry/DLQ. */
function planFor(plan: string | undefined): CoachPlan | null {
  if (!plan) return null;
  return COACH_PLAN_BY_KEY[plan as CoachSubscriptionPlan] ?? null;
}

// ── 1. Coach onboarding drip ────────────────────────────────────────────────

/** Sequence steps in send order. Day offsets are relative to the
 *  coach_subscriptions row's created_at (the moment the coach picked a plan). */
export const COACH_ONBOARDING_STEPS = ["day_1", "day_3", "day_7"] as const;
export type CoachOnboardingStep = (typeof COACH_ONBOARDING_STEPS)[number];

export const COACH_ONBOARDING_STEP_OFFSET_DAYS: Record<CoachOnboardingStep, number> = {
  day_1: 1,
  day_3: 3,
  day_7: 7,
};

export const COACH_ONBOARDING_STEP_SUBJECTS: Record<CoachOnboardingStep, string> = {
  day_1: "Invite your first client",
  day_3: "Make Compound yours",
  day_7: "How's your first week going?",
};

export interface CoachOnboardingRenderInput {
  /** Coach's first name; caller substitutes "there" when unknown. */
  firstName: string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:   string;
  /** coach_subscriptions.plan — drives seat counts + the Pro branding copy. */
  plan?:     string;
}

export interface CoachFunnelRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

/**
 * Render one onboarding step. Returns null for an unknown step so the queue
 * consumer can take its established `email_no_body` skip path instead of
 * throwing a message into retry/DLQ (deploy-skew rule).
 */
export function renderCoachOnboardingEmail(
  step: string,
  input: CoachOnboardingRenderInput,
): CoachFunnelRendered | null {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);
  const hi = para(`Hi ${name},`);
  const plan = planFor(input.plan);

  switch (step as CoachOnboardingStep) {
    case "day_1": { // invite the first client — plan-aware sponsored-seat count
      const seatLine = plan
        ? `Your ${escapeHtml(plan.name)} plan includes <strong>${plan.includedSponsoredSeats} sponsored client seats</strong>`
        : `Your plan includes <strong>sponsored client seats</strong>`;
      return {
        subject: COACH_ONBOARDING_STEP_SUBJECTS.day_1,
        bodyHtml:
          preheader("Sponsored seats are already in your plan — your clients never see a paywall.")
          + hi
          + para(`Welcome to Compound for Coaches. The single highest-leverage thing you can do today: <strong>invite your first client</strong>.`)
          + para(`${seatLine} — every client you invite gets the full budgeting app at no cost to them. You look like the coach who gives their clients a professional tool; they never see a paywall.`)
          + btn(`${siteUrl}/coach/invite`, "Invite your first client →")
          + para(`It takes about a minute: enter their email, add a personal note if you like, and Compound handles the rest.`)
          + teamSignoff(),
      };
    }
    case "day_3": { // make it yours — method for everyone, branding when Pro
      const brandingPara =
        plan?.plan === "pro"
          ? para(`And since you're on Pro: upload your <strong>logo and tagline</strong> in <a href="${siteUrl}/coach/settings" style="color:${PRIMARY};font-weight:700">settings</a> and client-facing surfaces carry your practice's branding — white-label is included in your plan.`)
          : "";
      return {
        subject: COACH_ONBOARDING_STEP_SUBJECTS.day_3,
        bodyHtml:
          preheader("Set your default method once — every client you invite inherits it.")
          + hi
          + para(`One setting makes every future client onboarding smoother: your <strong>default budgeting method</strong> — Plan Ahead, envelope, zero-based, 50/30/20, or pay-yourself-first. New client invites inherit it automatically, so the app your clients open already matches what you teach.`)
          + brandingPara
          + btn(`${siteUrl}/coach/settings/methodology`, "Set your default method →")
          + teamSignoff(),
      };
    }
    case "day_7": // founder note — 15-min walkthrough offer, reply-to is read
      return {
        subject: COACH_ONBOARDING_STEP_SUBJECTS.day_7,
        bodyHtml:
          preheader("A genuine offer from the person who builds this.")
          + hi
          + para(`I'm David — I build Make It Compound.`)
          + para(`You've been on the coach platform about a week now, and I'd like to make you a standing offer: a <strong>15-minute walkthrough</strong>, just you and me — the client dashboard, sponsored seats, branding, whatever would be most useful for how you actually run your practice. <strong>Hit reply</strong> and we'll find a time.`)
          + para(`And if a call isn't your thing, reply anyway — what's working? What's clunky? I read every response, and it's the most useful feedback I get.`)
          + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— David</p>`
          + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">Replies to this email come straight to me.</p>`,
      };
    default:
      return null;
  }
}

// ── 2. Approved-but-never-subscribed recovery ───────────────────────────────

/** Days after approval before the recovery email sends. */
export const COACH_PLAN_RECOVERY_OFFSET_DAYS = 3;

export const COACH_PLAN_RECOVERY_SUBJECT = "Your coach spot is ready";

export interface CoachPlanRecoveryRenderInput {
  firstName: string;
  siteUrl:   string;
}

export function renderCoachPlanRecoveryEmail(
  input: CoachPlanRecoveryRenderInput,
): CoachFunnelRendered {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);
  const starter = COACH_PLAN_BY_KEY.starter;
  return {
    subject: COACH_PLAN_RECOVERY_SUBJECT,
    bodyHtml:
      preheader("Approved and waiting — pick a plan whenever you're ready.")
      + para(`Hi ${name},`)
      + para(`A few days ago your application to <strong>Compound for Coaches</strong> was approved — your spot is ready whenever you are. The one step left is picking a plan.`)
      + para(`Plans start at <strong>$${starter.priceUsd}/mo</strong> with <strong>${starter.includedSponsoredSeats} sponsored client seats included</strong> — every client you bring on gets the full budgeting app at no extra cost to them.`)
      + btn(`${siteUrl}/coach/onboarding`, "Choose your plan →")
      + para(`Questions before you commit? Just reply — a real person reads these.`)
      + teamSignoff(),
  };
}

// ── 3. Sponsored-seat utilization (monthly) ─────────────────────────────────

/** Minimum unused sponsored seats before the monthly email sends. */
export const COACH_SEAT_UTILIZATION_MIN_UNUSED = 3;

export function coachSeatUtilizationSubject(unusedSeats: number): string {
  return `${unusedSeats} sponsored seats are waiting for your clients`;
}

export interface CoachSeatUtilizationRenderInput {
  firstName:   string;
  siteUrl:     string;
  /** included − active seats, computed by the producer (always ≥ the send floor). */
  unusedSeats: number;
  /** coach_subscriptions.plan — names the plan + total allotment when known. */
  plan?:       string;
}

export function renderCoachSeatUtilizationEmail(
  input: CoachSeatUtilizationRenderInput,
): CoachFunnelRendered {
  const { siteUrl, unusedSeats } = input;
  const name = escapeHtml(input.firstName);
  const plan = planFor(input.plan);
  const allotment = plan
    ? `Your ${escapeHtml(plan.name)} plan includes <strong>${plan.includedSponsoredSeats} sponsored client seats</strong>, and <strong>${unusedSeats}</strong> of them are sitting unused.`
    : `Your plan includes sponsored client seats, and <strong>${unusedSeats}</strong> of them are sitting unused.`;
  return {
    subject: coachSeatUtilizationSubject(unusedSeats),
    bodyHtml:
      preheader("Each unused seat is a client who could be on the app free, today.")
      + para(`Hi ${name},`)
      + para(`Quick number worth knowing: ${allotment}`)
      + para(`Each one is a client who gets Compound <strong>free with you</strong> — bank sync, budget, the full app — already covered by what you're paying today.`)
      + btn(`${siteUrl}/coach/invite`, "Invite a client →")
      + para(`Inviting takes about a minute per client, and you'll see their real numbers on your dashboard between sessions.`)
      + teamSignoff(),
  };
}
