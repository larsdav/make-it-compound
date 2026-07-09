/**
 * Base→Plus upsell email body (one email, once ever per user).
 *
 * Targets Base-tier subscribers already doing BY HAND what Compound Plus does
 * automatically — the two Plus-demand signals visible in D1:
 *
 *   • `investments` — manual `account_holdings` rows (source ≠ 'plaid').
 *     Plus keeps holdings synced live via Plaid Investments.
 *   • `property`    — a manually-valued property account
 *     (`accounts.subtype='property'` with `home_value_auto_sync=0`).
 *     Plus refreshes the home value automatically every month (AVM).
 *
 * The producer cron (src/workers/cron/plus-upsell.ts) picks the STRONGEST
 * angle present (investments preferred — the recurring manual-entry pain is
 * sharper) and the email names the user's actual situation; it never lists
 * features they show no signal for. Pricing comes from the canonical display
 * constants in app/(main)/_home/pricing-constants.ts — never hard-coded — and
 * the CTA links /app/settings/billing, where `ChangeTierButton` /
 * `UpgradeToPlus` perform the actual tier change (webhook stays the sole
 * subscriptions writer).
 *
 * Copy is methodology-neutral — the trademarked "Plan Ahead Method" NEVER
 * appears in client-facing mail (CLAUDE.md budget-methods rule).
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "plus_upsell" in src/workers/queue-consumer.ts), which wraps the
 * returned body in its shared branded shell and appends the product_updates
 * unsubscribe footer — so this module returns INNER html only. Like
 * activation-drip.ts it is plain table-safe HTML with the email-palette hexes
 * and stays import-light (pricing constants only) so the consumer worker
 * pulls in nothing else.
 */

import {
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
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

/** Display dollars — "$169" for whole amounts, "$16.99" otherwise. */
function usd(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/** The two Plus-demand angles, strongest first (producer preference order). */
export const PLUS_UPSELL_ANGLES = ["investments", "property"] as const;
export type PlusUpsellAngle = (typeof PLUS_UPSELL_ANGLES)[number];

export const PLUS_UPSELL_SUBJECTS: Record<PlusUpsellAngle, string> = {
  investments: "You're updating your portfolio by hand",
  property:    "Your home's value can update itself",
};

export interface PlusUpsellRenderInput {
  /** User's first name; caller substitutes "there" when unknown. */
  firstName: string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:   string;
}

export interface PlusUpsellRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

/**
 * Render one angle. Returns null for an unknown angle so the queue consumer
 * can take its established `email_no_body` skip path instead of throwing a
 * message into retry/DLQ (deploy-skew rule).
 */
export function renderPlusUpsellEmail(
  angle: string,
  input: PlusUpsellRenderInput,
): PlusUpsellRendered | null {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);
  const hi = para(`Hi ${name},`);
  // Honest pricing, derived from the canonical display constants (which must
  // match the Paddle products) — never a hard-coded dollar string.
  const pricingLine = para(
    `Plus is ${usd(PRICE_PLUS_MONTHLY_USD)}/month, or ${usd(PRICE_PLUS_ANNUAL_USD)}/year. Everything in your Base plan stays exactly as it is — Plus only adds on top.`,
  );
  const closing =
    `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`
    + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">Happy doing it by hand? That's completely fine — manual entry stays free, forever.</p>`;

  switch (angle as PlusUpsellAngle) {
    case "investments": // manual account_holdings rows → live Plaid holdings sync
      return {
        subject: PLUS_UPSELL_SUBJECTS.investments,
        bodyHtml:
          preheader("Compound Plus keeps your holdings synced automatically — no more manual updates.")
          + hi
          + para(`We noticed you've been tracking investment holdings in Compound <strong>by hand</strong> — entering positions and keeping values current yourself. That diligence is genuinely great; the typing is the part that shouldn't be your job.`)
          + para(`<strong>Compound Plus</strong> connects your brokerage through Plaid and keeps your holdings synced <strong>automatically</strong> — positions and values update on their own, and your net worth stays current without you touching a thing. Plus also adds investment analysis on top of the live data.`)
          + pricingLine
          + btn(`${siteUrl}/app/settings/billing`, "Upgrade to Plus →")
          + closing,
      };
    case "property": // manually-valued property account → automatic AVM refresh
      return {
        subject: PLUS_UPSELL_SUBJECTS.property,
        bodyHtml:
          preheader("Compound Plus re-estimates your property's value automatically every month.")
          + hi
          + para(`You've added a property to your net worth in Compound and you're keeping its value current <strong>by hand</strong>. Home values drift every month — which means your net worth is only as fresh as your last manual edit.`)
          + para(`<strong>Compound Plus</strong> tracks it for you: attach the address once and Compound <strong>re-estimates the value automatically every month</strong> using professional valuation data, flowing straight into your net worth. No more guessing, no more stale numbers.`)
          + pricingLine
          + btn(`${siteUrl}/app/settings/billing`, "Upgrade to Plus →")
          + closing,
      };
    default:
      return null;
  }
}
