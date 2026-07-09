/**
 * Consumer activation-drip email bodies (3 steps, day 1/3/7 after signup).
 *
 * Targets the classic stall: signed up, never connected a bank / finished
 * setup. Day 1 tackles the trust hesitation around connecting a bank head-on;
 * day 3 offers the four budget methods in one line each; day 7 is a personal
 * founder note that pitches nothing and genuinely asks what got in the way
 * (the consumer sets `reply_to` to a read inbox for that step).
 *
 * Copy is methodology-neutral — the trademarked "Plan Ahead Method" NEVER
 * appears in client-facing mail (CLAUDE.md budget-methods rule; coach
 * outreach only).
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "activation_nudge" in src/workers/queue-consumer.ts), which wraps the
 * returned body in its shared branded shell (`wrap`) and appends the
 * product_updates unsubscribe footer — so this module returns INNER html
 * only. Like coach-nurture.ts it is plain table-safe HTML with the
 * email-palette hexes (emails can't use Tailwind; these constants mirror the
 * queue-consumer shell), and it is deliberately dependency-free so importing
 * it from the consumer worker pulls in nothing else. The producer cron
 * (src/workers/cron/activation-drip.ts) imports the step/offset/subject
 * constants from here — single source of truth for the sequence shape.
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

/** Sequence steps in send order. Day offsets are relative to profile creation. */
export const ACTIVATION_STEPS = ["day_1", "day_3", "day_7"] as const;
export type ActivationStep = (typeof ACTIVATION_STEPS)[number];

export const ACTIVATION_STEP_OFFSET_DAYS: Record<ActivationStep, number> = {
  day_1: 1,
  day_3: 3,
  day_7: 7,
};

export const ACTIVATION_STEP_SUBJECTS: Record<ActivationStep, string> = {
  day_1: "Get your first budget win",
  day_3: "Pick the budgeting method that fits you",
  day_7: "What's in the way?",
};

export interface ActivationDripRenderInput {
  /** User's first name; caller substitutes "there" when unknown. */
  firstName: string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:   string;
}

export interface ActivationDripRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

/**
 * Render one step. Returns null for an unknown step so the queue consumer can
 * take its established `email_no_body` skip path instead of throwing a
 * message into retry/DLQ (deploy-skew rule).
 */
export function renderActivationDripEmail(
  step: string,
  input: ActivationDripRenderInput,
): ActivationDripRendered | null {
  const { siteUrl } = input;
  const name = escapeHtml(input.firstName);
  const hi = para(`Hi ${name},`);

  switch (step as ActivationStep) {
    case "day_1": // connect a bank — address the trust hesitation directly
      return {
        subject: ACTIVATION_STEP_SUBJECTS.day_1,
        bodyHtml:
          preheader("Read-only bank connection, about two minutes — the app fills itself in.")
          + hi
          + para(`The fastest way to a budget that reflects your real life: <strong>connect your bank</strong>. It takes about two minutes, and Compound fills in your accounts and transactions automatically — no spreadsheets, no manual entry.`)
          + para(`A note on safety, because it matters: the connection is <strong>read-only</strong> and made through Plaid, the same service thousands of banks and finance apps rely on. Your login credentials go directly to your bank — <strong>we never see or store them</strong> — and everything is encrypted. Compound can see transactions; it can never move money.`)
          + btn(`${siteUrl}/app`, "Connect your bank →")
          + para(`Two minutes now, and the app does the bookkeeping forever after.`)
          + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`,
      };
    case "day_3": // the four methods, one line each — methodology-neutral copy
      return {
        subject: ACTIVATION_STEP_SUBJECTS.day_3,
        bodyHtml:
          preheader("Envelope, zero-based, 50/30/20, or pay-yourself-first — in plain words.")
          + hi
          + para(`There's no one right way to budget — only the way you'll actually stick with. Compound has four methods built in; here's each in one line:`)
          + `<ul style="margin:0 0 16px;padding-left:22px;font-size:15px;color:${BLACK};line-height:1.65">
<li style="margin-bottom:6px"><strong>Envelope</strong> — give every spending category its own envelope of money; when an envelope is empty, that category is done for the month.</li>
<li style="margin-bottom:6px"><strong>Zero-based</strong> — give every dollar of income a job until nothing is left unassigned.</li>
<li style="margin-bottom:6px"><strong>50/30/20</strong> — one simple split: 50% needs, 30% wants, 20% saving and debt payoff.</li>
<li><strong>Pay-yourself-first</strong> — move your savings out the moment you're paid, then spend the rest without guilt.</li>
</ul>`
          + para(`Pick whichever sounds most like you — you can switch later without losing anything.`)
          + btn(`${siteUrl}/app`, "Continue your setup →")
          + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— The Compound team</p>`,
      };
    case "day_7": // personal founder note — zero features pitched, reply-to is read
      return {
        subject: ACTIVATION_STEP_SUBJECTS.day_7,
        bodyHtml:
          preheader("A genuine question, not a pitch.")
          + hi
          + para(`I'm David — I build Make It Compound.`)
          + para(`You signed up about a week ago, and it looks like setup never quite got finished. That's completely fine — but I'd genuinely like to know what got in the way.`)
          + para(`Was something confusing? Did connecting a bank feel like too big a step? Did life just get busy? Whatever it was, <strong>hit reply and tell me</strong> — I read every response, and it's the most useful feedback I get.`)
          + para(`No pitch here. If it turned out this isn't the right fit for you, that's a useful answer too.`)
          + `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— David</p>`
          + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">Replies to this email come straight to me.</p>`,
      };
    default:
      return null;
  }
}
