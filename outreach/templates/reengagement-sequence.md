# Coach Re-engagement Sequence — 3 emails / ~3 weeks (Track A2)

> **Implemented in-product on Resend (2026-07-11).** Every `/coaches/apply`
> application is auto-enrolled by `submitCoachApplication`
> (`lib/marketing/reengagement.ts` → `coach_reengagement_enrollments`,
> migration 0135) and the consumer worker's daily cron
> (`src/workers/cron/coach-reengagement.ts`) sends each due step through the
> standard EMAIL_QUEUE Resend path — **only while the coach still has no
> `coach_subscriptions` row** (picking a plan, a rejected application, or a
> scheduled deletion ends the sequence; a still-pending application defers a
> step rather than sending "pick a plan" mail we're the blocker on). The HTML
> bodies live in `lib/email/templates/coach-reengagement.ts` — **this file is
> the copy source of truth; edit both together.** Unsubscribe:
> `/unsubscribe?channel=coach_reengagement` (per-applicant stored token,
> permanent); a coach_nurture unsubscribe on the same email is honored too.

For coaches who applied at `/coaches/apply` but never picked a paid plan —
the warmest list we have. Day 3 / day 10 / day 21 after application.

From: David Larsen <david@makeitcompound.com> · replies go to the admin
mailbox and are answered personally · every email carries a working
unsubscribe. Tone: peer-to-peer, honest, zero hard sell until email 3.
Each email ≤150 words.

---

## Email 1 — Day 3 · "What's blocking you?"

**Subject:** What's blocking you?
**Preview:** One question — and I actually read the replies.

Hi {{first_name}},

Your application to Compound for Coaches went through, but you haven't picked a plan yet. No pitch here — I genuinely want to know:

**What's blocking you?**

Price, a feature you couldn't find, a client situation that makes the timing wrong — whatever it is, hit reply and tell me. One sentence is plenty.

I read and answer every reply myself. If Compound isn't the right fit for your practice, I'd rather know why than guess.

— David

---

## Email 2 — Day 10 · Objection handling

**Subject:** Three questions coaches ask before picking a plan
**Preview:** Price, migration effort, and whether clients will actually use it.

Hi {{first_name}},

Still on the fence? Here are the three questions I hear most from coaches at exactly this stage — with honest answers.

**"Is it worth the price?"** Starter is $79/mo with 10 sponsored client seats included — your clients never pay for software. Ten clients on a typical per-client budgeting tool costs more, and they'd each be paying separately.

**"Moving my practice sounds like work."** The free Client Onboarding Kit (intake questionnaire, first-session agenda, method-fit quiz) was built for exactly this, and a client's setup — connect a bank, pick a method — is one sitting.

**"Will my clients actually use an app?"** They connect their bank once; after that the app does the remembering. And you see their real numbers between sessions either way.

See the coach dashboard: [makeitcompound.com/coaches/demo](https://makeitcompound.com/coaches/demo)

— David

---

## Email 3 — Day 21 · Founder's note

**Subject:** Closing the loop
**Preview:** Last note from me — the door stays open.

Hi {{first_name}},

Closing the loop — this is the last note I'll send about your application.

Honest version: Compound is a new product, and I'm the founder writing these myself. Every coach who joins right now shapes what gets built next, and gets a direct line to me while doing it. That's the trade for betting on something new.

If there's a version of this that works for your practice, I'd love 15 minutes to find it with you: {{CALENDLY_URL}}

And if now's not the time, no hard feelings — your application stays on file, and the door stays open at [makeitcompound.com/coaches](https://makeitcompound.com/coaches).

Rooting for your practice either way.

— David
