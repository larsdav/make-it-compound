/**
 * Coach re-engagement drip email bodies (3 steps, day 3/10/21 after a
 * /coaches/apply application with no paid plan picked — marketing-plan
 * Track A2).
 *
 * Copy is a faithful HTML rendering of
 * outreach/templates/reengagement-sequence.md — peer-to-peer founder voice,
 * zero hard sell until email 3; light editing for HTML structure only. Keep
 * the two in sync: copy changes land in BOTH files.
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "coach_reengagement" in src/workers/queue-consumer.ts), which wraps
 * the returned body in its shared branded shell (`wrap`, coach audience) and
 * appends the stored-token unsubscribe footer — so this module returns INNER
 * html only. Like coach-nurture.ts it is plain table-safe HTML with the
 * email-palette hexes (emails can't use Tailwind; these constants mirror the
 * queue-consumer shell), and it is deliberately dependency-free so importing
 * it from the consumer worker pulls in nothing else.
 */

const PRIMARY = "#0E5A41"; // brand evergreen (email-safe constant)
const BLACK   = "#11281F"; // primary text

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

function signoff(): string {
  return `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— David</p>`;
}

export interface CoachReengagementRenderInput {
  /** Applicant's first name; caller substitutes "there" when unknown. */
  firstName:   string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:     string;
  /** Booking link for email 3 (NEXT_PUBLIC_CALENDLY_URL, with the caller's fallback). */
  calendlyUrl: string;
}

export interface CoachReengagementRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

/**
 * Render one step (1–3). Returns null for an out-of-range step so the queue
 * consumer can take its established `email_no_body` skip path instead of
 * throwing a message into retry/DLQ.
 */
export function renderCoachReengagementEmail(
  step: number,
  input: CoachReengagementRenderInput,
): CoachReengagementRendered | null {
  const { siteUrl, calendlyUrl } = input;
  const name = escapeHtml(input.firstName);
  const hi = para(`Hi ${name},`);

  switch (step) {
    case 1: // Day 3 — "What's blocking you?"
      return {
        subject: "What's blocking you?",
        bodyHtml:
          preheader("One question — and I actually read the replies.")
          + hi
          + para(`Your application to Compound for Coaches went through, but you haven't picked a plan yet. No pitch here — I genuinely want to know:`)
          + para(`<strong>What's blocking you?</strong>`)
          + para(`Price, a feature you couldn't find, a client situation that makes the timing wrong — whatever it is, hit reply and tell me. One sentence is plenty.`)
          + para(`I read and answer every reply myself. If Compound isn't the right fit for your practice, I'd rather know why than guess.`)
          + signoff(),
      };
    case 2: // Day 10 — objection handling
      return {
        subject: "Three questions coaches ask before picking a plan",
        bodyHtml:
          preheader("Price, migration effort, and whether clients will actually use it.")
          + hi
          + para(`Still on the fence? Here are the three questions I hear most from coaches at exactly this stage — with honest answers.`)
          + para(`<strong>&ldquo;Is it worth the price?&rdquo;</strong> Starter is $79/mo with 10 sponsored client seats included — your clients never pay for software. Ten clients on a typical per-client budgeting tool costs more, and they'd each be paying separately.`)
          + para(`<strong>&ldquo;Moving my practice sounds like work.&rdquo;</strong> The free Client Onboarding Kit (intake questionnaire, first-session agenda, method-fit quiz) was built for exactly this, and a client's setup — connect a bank, pick a method — is one sitting.`)
          + para(`<strong>&ldquo;Will my clients actually use an app?&rdquo;</strong> They connect their bank once; after that the app does the remembering. And you see their real numbers between sessions either way.`)
          + btn(`${siteUrl}/coaches/demo`, "See the coach dashboard →")
          + signoff(),
      };
    case 3: // Day 21 — founder's note, closing the loop
      return {
        subject: "Closing the loop",
        bodyHtml:
          preheader("Last note from me — the door stays open.")
          + hi
          + para(`Closing the loop — this is the last note I'll send about your application.`)
          + para(`Honest version: Compound is a new product, and I'm the founder writing these myself. Every coach who joins right now shapes what gets built next, and gets a direct line to me while doing it. That's the trade for betting on something new.`)
          + para(`If there's a version of this that works for your practice, I'd love 15 minutes to find it with you.`)
          + btn(calendlyUrl, "Book 15 minutes →")
          + para(`And if now's not the time, no hard feelings — your application stays on file, and the door stays open at <a href="${siteUrl}/coaches" style="color:${PRIMARY};font-weight:700">makeitcompound.com/coaches</a>.`)
          + para(`Rooting for your practice either way.`)
          + signoff(),
      };
    default:
      return null;
  }
}
