/**
 * Coach-nurture drip email bodies (5 steps, day 0/3/7/14/21).
 *
 * Copy is a faithful HTML rendering of outreach/templates/nurture-sequence.md
 * — peer-to-peer tone, zero hard sell until email 5; light editing for HTML
 * structure only. Keep the two in sync: copy changes land in BOTH files.
 *
 * Rendered by the consumer worker's queue path (sendQueuedEmail → renderEmail
 * case "coach_nurture" in src/workers/queue-consumer.ts), which wraps the
 * returned body in its shared branded shell (`wrap`) and appends the lead
 * unsubscribe footer — so this module returns INNER html only. Like
 * monthly-report.ts it is plain table-safe HTML with the email-palette hexes
 * (emails can't use Tailwind; these constants mirror the queue-consumer
 * shell), and it is deliberately dependency-free so importing it from the
 * consumer worker pulls in nothing else.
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

function signoff(): string {
  return `<p style="margin:4px 0 0;font-size:15px;color:${BLACK};line-height:1.65">— David</p>`;
}

export interface CoachNurtureRenderInput {
  /** Lead's first name; caller substitutes "there" when unknown. */
  firstName:   string;
  /** Marketing-site origin, e.g. https://makeitcompound.com (no trailing slash). */
  siteUrl:     string;
  /** Booking link for email 5 (NEXT_PUBLIC_CALENDLY_URL, with the caller's fallback). */
  calendlyUrl: string;
}

export interface CoachNurtureRendered {
  subject:  string;
  /** Inner HTML — the caller wraps it in the branded shell + unsub footer. */
  bodyHtml: string;
}

/**
 * Render one step (1–5). Returns null for an out-of-range step so the queue
 * consumer can take its established `email_no_body` skip path instead of
 * throwing a message into retry/DLQ.
 */
export function renderCoachNurtureEmail(
  step: number,
  input: CoachNurtureRenderInput,
): CoachNurtureRendered | null {
  const { siteUrl, calendlyUrl } = input;
  const name = escapeHtml(input.firstName);
  const hi = para(`Hi ${name},`);

  switch (step) {
    case 1: // Day 0 — "Your Client Onboarding Kit"
      return {
        subject: "Your Client Onboarding Kit is here",
        bodyHtml:
          preheader("Intake questionnaire, first-session agenda, method-fit quiz.")
          + hi
          + para(`Here's your kit: <a href="${siteUrl}/coaches/toolkit/kit" style="color:${PRIMARY};font-weight:700">The Financial Coach's Client Onboarding Kit</a>`)
          + btn(`${siteUrl}/coaches/toolkit/kit`, "Open the kit →")
          + para("Inside:")
          + `<ul style="margin:0 0 16px;padding-left:22px;font-size:15px;color:${BLACK};line-height:1.65">
<li style="margin-bottom:6px">A 20-question client intake questionnaire (money history, stress points, goals)</li>
<li style="margin-bottom:6px">A 60-minute first-session agenda that ends with one concrete quick win</li>
<li>A budget-method fit quiz — matches each client to envelope, zero-based, 50/30/20, or pay-yourself-first</li>
</ul>`
          + para("Print it, brand it, make it yours. No strings.")
          + para(`I'm David — I build Make It Compound, a budgeting platform for coaches and their clients. Over the next couple of weeks I'll send a handful of short notes on running a coaching practice with better tooling. Not useful? Unsubscribe below, no hard feelings.`)
          + signoff(),
      };
    case 2: // Day 3 — the sponsored-seat model
      return {
        subject: "What if your clients never paid for budgeting software?",
        bodyHtml:
          preheader("The economics of coach-sponsored seats.")
          + hi
          + para(`The most common friction I hear from coaches: <em>"I want clients on a real budgeting tool, but asking them to buy another subscription — while they're paying me to get OUT of debt — feels wrong."</em>`)
          + para(`So we inverted it. In Compound for Coaches, <strong>you sponsor your clients' seats</strong> — they're included in your plan (10–50 seats depending on tier). Your client downloads the app, connects their bank, and never sees a paywall. You look like the coach who <em>gives</em> their clients a professional tool.`)
          + para(`What you get back: live visibility. Real transactions, real budget adherence, between sessions — no screenshots, no shared spreadsheets, no "how did the month actually go?"`)
          + para("More on that view next time.")
          + signoff(),
      };
    case 3: // Day 7 — the between-session problem
      return {
        subject: "The 27 days between sessions",
        bodyHtml:
          preheader("Where coaching outcomes are actually decided.")
          + hi
          + para("A client sees you maybe 60–90 minutes a month. The budget succeeds or fails in the other 27 days — and most coaches are blind for all of them.")
          + para(`The coach dashboard in Compound shows every client's real position: budget vs. actual by category, upcoming bills, drift warnings. You spot the client who's gone quiet AND gone over in week 2 — and send a two-line check-in that saves the month. Clients consistently name that check-in as the reason coaching "worked this time."`)
          + para(`Also: session notes live next to the client's numbers, and everything can run under <strong>your branding</strong> — your logo, your practice name (Pro plan).`)
          + signoff(),
      };
    case 4: // Day 14 — method flexibility
      return {
        subject: "Your method, their app",
        bodyHtml:
          preheader("Envelope, zero-based, 50/30/20, pay-yourself-first — or yours.")
          + hi
          + para(`Every coach has a methodology. Most budgeting apps force <em>theirs</em>.`)
          + para(`Compound ships envelope budgeting, zero-based, 50/30/20, and pay-yourself-first as first-class methods — you set a default for your practice, or choose per client (that's what the fit quiz in your kit maps to). On the Pro plan you can define a fully <strong>custom method</strong>: your buckets, your rules, your color system, pushed to every client you onboard.`)
          + para("The client just sees a clean app that matches what you taught them. You see everyone's progress in one place.")
          + signoff(),
      };
    case 5: // Day 21 — the invitation
      return {
        subject: "Want to see it with your practice's name on it?",
        bodyHtml:
          preheader("15 minutes, live walkthrough, your questions.")
          + hi
          + para(`Last note in this series. If any of this has been interesting, here's the ask: <strong>15 minutes, live walkthrough</strong> — I'll show the coach dashboard, sponsored seats, and the white-label setup, and you can pressure-test it against how you actually run your practice.`)
          + btn(calendlyUrl, "Book 15 minutes →")
          + para(`Prefer to poke around solo? Plans and the application are at <a href="${siteUrl}/coaches" style="color:${PRIMARY};font-weight:700">makeitcompound.com/coaches</a> — Starter is $79/mo with 10 sponsored client seats included.`)
          + para("Either way, the kit is yours and I'm glad it's in your practice. Reply to this email anytime — it's really me.")
          + signoff()
          + `<p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6">Booking link: <a href="${calendlyUrl}" style="color:${PRIMARY}">${escapeHtml(calendlyUrl)}</a></p>`,
      };
    default:
      return null;
  }
}
