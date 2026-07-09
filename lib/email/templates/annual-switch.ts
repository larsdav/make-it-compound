/**
 * Monthly→annual switch email body (one email, once ever per user).
 *
 * Targets consumers who have been paying MONTHLY for ≥90 days
 * (`ANNUAL_SWITCH_MIN_TENURE_DAYS`) with an `active` sub and no pending
 * cancellation — people who have already decided Compound is worth paying
 * for, where annual is simply cheaper for the same thing. The savings figure
 * is DERIVED from the canonical display constants in
 * app/(main)/_home/pricing-constants.ts (12 × monthly − annual, per tier) —
 * never a hard-coded dollar string — so a repricing can't silently make this
 * email lie. The CTA links /app/settings/billing, where `ChangePlanButton`
 * performs the in-place cycle switch (webhook stays the sole subscriptions
 * writer). This is the email complement of the in-app `AnnualUpsellBanner`.
 *
 * `tier` is the subscriptions row's plan_tier ("base"|"plus") — typed as
 * string so an unknown future tier renders the Base copy instead of failing
 * the message (deploy-skew rule, mirrors coach_onboarding's `plan`).
 *
 * Copy is methodology-neutral — the trademarked "Plan Ahead Method" NEVER
 * appears in client-facing mail (CLAUDE.md budget-methods rule).
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "annual_switch" in src/workers/queue-consumer.ts), which wraps the
 * returned body in its shared branded shell and appends the product_updates
 * unsubscribe footer — so this module returns INNER html only. Import-light
 * (pricing constants only) so the consumer worker pulls in nothing else.
 */

import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_USD,
  PRICE_ANNUAL_SAVINGS_PCT,
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
  PRICE_PLUS_ANNUAL_SAVINGS_PCT,
} from "@/app/(main)/_home/pricing-constants";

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

/** Display dollars — "$99" for whole amounts, "$9.99" otherwise. */
function usd(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/** Minimum days on the monthly plan before the switch nudge sends. */
export const ANNUAL_SWITCH_MIN_TENURE_DAYS = 90;

/** Absolute annual savings for the Plus pair (12 × monthly − annual, whole
 *  dollars) — the Base pair's equivalent already exists as
 *  PRICE_ANNUAL_SAVINGS_USD in pricing-constants. */
export const PRICE_PLUS_ANNUAL_SAVINGS_USD = Math.round(
  PRICE_PLUS_MONTHLY_USD * 12 - PRICE_PLUS_ANNUAL_USD,
);

/** Per-tier (monthly, annual, savings) tuple; unknown tier → Base (deploy skew). */
function pricesForTier(tier: string): { monthly: number; annual: number; saveUsd: number; savePct: number } {
  return tier === "plus"
    ? { monthly: PRICE_PLUS_MONTHLY_USD, annual: PRICE_PLUS_ANNUAL_USD, saveUsd: PRICE_PLUS_ANNUAL_SAVINGS_USD, savePct: PRICE_PLUS_ANNUAL_SAVINGS_PCT }
    : { monthly: PRICE_MONTHLY_USD,      annual: PRICE_ANNUAL_USD,      saveUsd: PRICE_ANNUAL_SAVINGS_USD,      savePct: PRICE_ANNUAL_SAVINGS_PCT };
}

/** Subject line — savings-led, derived from the tier's constants. */
export function annualSwitchSubject(tier: string): string {
  const { saveUsd } = pricesForTier(tier);
  return `Same Compound, ${usd(saveUsd)} less per year`;
}

export interface AnnualSwitchRenderInput {
  /** User's first name; caller substitutes "there" when unknown. */
  firstName: string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:   string;
  /** subscriptions.plan_tier ("base"|"plus"); unknown values render Base copy. */
  tier:      string;
}

export interface AnnualSwitchRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

export function renderAnnualSwitchEmail(input: AnnualSwitchRenderInput): AnnualSwitchRendered {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);
  const { monthly, annual, saveUsd, savePct } = pricesForTier(input.tier);
  const twelveMonths = usd(Math.round(monthly * 12 * 100) / 100);

  return {
    subject: annualSwitchSubject(input.tier),
    bodyHtml:
      preheader(`Switch to the annual plan and pay ${usd(annual)}/year instead of ${twelveMonths} — about ${savePct}% less.`)
      + para(`Hi ${name},`)
      + para(`You've been budgeting with Compound month-to-month for a while now, so here's a simple heads-up you might be leaving money on the table:`)
      + para(`Twelve months at ${usd(monthly)}/month comes to <strong>${twelveMonths}</strong>. The annual plan is <strong>${usd(annual)}/year</strong> — the exact same Compound, about <strong>${usd(saveUsd)} (${savePct}%) less per year</strong>.`)
      + para(`Switching takes one click in billing settings and applies from your next renewal. Nothing else changes — same plan, same features, same data.`)
      + btn(`${siteUrl}/app/settings/billing`, "Switch to annual →")
      + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`
      + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">Prefer monthly? Also completely fine — this is the only time we'll bring it up.</p>`,
  };
}
