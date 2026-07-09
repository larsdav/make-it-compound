/**
 * Struggling-user → coach-directory nudge email body (at most once per 6
 * months per user).
 *
 * Targets consumers who have been over budget in ≥3 CONSECUTIVE recent months
 * (`COACH_DIRECTORY_NUDGE_MONTHS`) — detected by the producer cron
 * (src/workers/cron/coach-directory-nudge.ts) from the threshold-alert
 * history the budget-judgment pipeline already wrote, never from a bespoke
 * spend query. The email offers a human: Compound coaches from the directory.
 *
 * TONE (non-negotiable): supportive, zero shame. Going over budget is framed
 * as the most normal thing in the world, and asking for help as the strong
 * move. The email NEVER names the user's categories or amounts — no dollar
 * figures, no "you overspent on X" — only the general observation that the
 * last few months have been hard to keep inside the plan. CTA is the in-app
 * coach directory (/app/find-a-coach — the same destination as the existing
 * contextual bell nudge in lib/budget/threshold-alerts.ts), with a secondary
 * link to the public /coaches directory for browsing logged-out.
 *
 * Copy is methodology-neutral — the trademarked "Plan Ahead Method" NEVER
 * appears in client-facing mail (CLAUDE.md budget-methods rule).
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "coach_directory_nudge" in src/workers/queue-consumer.ts), which wraps
 * the returned body in its shared branded shell and appends the
 * product_updates unsubscribe footer — so this module returns INNER html
 * only. Deliberately dependency-free so importing it from the consumer worker
 * pulls in nothing else.
 */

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

export const COACH_DIRECTORY_NUDGE_SUBJECT =
  "Budgeting alone is the hard way";

/** Consecutive over-budget months required before the nudge sends. */
export const COACH_DIRECTORY_NUDGE_MONTHS = 3;

/** Minimum days between two nudges to the same user (~6 months). */
export const COACH_DIRECTORY_NUDGE_RESEND_DAYS = 183;

export interface CoachDirectoryNudgeRenderInput {
  /** User's first name; caller substitutes "there" when unknown. */
  firstName: string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:   string;
}

export interface CoachDirectoryNudgeRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

export function renderCoachDirectoryNudgeEmail(
  input: CoachDirectoryNudgeRenderInput,
): CoachDirectoryNudgeRendered {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);

  return {
    subject: COACH_DIRECTORY_NUDGE_SUBJECT,
    bodyHtml:
      preheader("A human in your corner helps more than another alert — intro chats are free.")
      + para(`Hi ${name},`)
      + para(`The last few months look like they've been hard to keep inside the plan. First, the important part: <strong>that is completely normal</strong>. Budgets go over. Life gets expensive in ways no spreadsheet predicts, and a tough stretch says nothing about you — it says you're in a tough stretch.`)
      + para(`Here's the thing though: <strong>budgeting alone is the hard way</strong>. When the same months keep running hot, another alert rarely fixes it — a person usually does.`)
      + para(`Compound has a directory of vetted financial coaches. If you connect with one, they can see your real numbers — read-only, only with your permission, and every access is logged — so the advice fits <em>your</em> actual life instead of a generic one. Many offer a free intro chat, and there's no pressure to commit to anything.`)
      + btn(`${siteUrl}/app/find-a-coach`, "Browse Compound coaches →")
      + para(`No judgment either way — your budget, your call. We're rooting for you.`)
      + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`
      + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">You can also browse coach profiles any time at <a href="${siteUrl}/coaches" style="color:${MUTED}">makeitcompound.com/coaches</a>.</p>`,
  };
}
