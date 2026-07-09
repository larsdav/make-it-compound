# Coach Nurture Sequence — 5 emails / ~3 weeks

> **Implemented in-product on Resend (2026-07-09) — Kit is NOT required.**
> Toolkit signups are auto-enrolled by `POST /api/subscribe`
> (`lib/marketing/nurture.ts` → `coach_nurture_enrollments`, migration 0125)
> and the consumer worker's daily cron (`src/workers/cron/coach-nurture.ts`)
> sends each due step through the standard EMAIL_QUEUE Resend path. The HTML
> bodies live in `lib/email/templates/coach-nurture.ts` — **this file is the
> copy source of truth; edit both together.** Unsubscribe:
> `/unsubscribe?channel=coach_nurture` (per-lead stored token).

For leads who opt in via the toolkit page (`/coaches/toolkit`) or reply
"not now" to cold outreach. The Kit-sequence / manual-Resend-broadcast options
below are superseded by the in-product drip above (kept for reference for
one-off cold-outreach use).

From: David Larsen <david@makeitcompound.com> · every email carries a working
unsubscribe. Tone: peer-to-peer, generous, zero hard sell until email 5.

---

## Email 1 — Day 0 · "Your Client Onboarding Kit"

**Subject:** Your Client Onboarding Kit is here
**Preview:** Intake questionnaire, first-session agenda, method-fit quiz.

Hi {{first_name}},

Here's your kit: **[The Financial Coach's Client Onboarding Kit](https://makeitcompound.com/coaches/toolkit/kit)**

Inside:
- A 20-question client intake questionnaire (money history, stress points, goals)
- A 60-minute first-session agenda that ends with one concrete quick win
- A budget-method fit quiz — matches each client to envelope, zero-based, 50/30/20, or pay-yourself-first

Print it, brand it, make it yours. No strings.

I'm David — I build Make It Compound, a budgeting platform for coaches and their clients. Over the next couple of weeks I'll send a handful of short notes on running a coaching practice with better tooling. Not useful? Unsubscribe below, no hard feelings.

— David

---

## Email 2 — Day 3 · The sponsored-seat model

**Subject:** What if your clients never paid for budgeting software?
**Preview:** The economics of coach-sponsored seats.

Hi {{first_name}},

The most common friction I hear from coaches: *"I want clients on a real budgeting tool, but asking them to buy another subscription — while they're paying me to get OUT of debt — feels wrong."*

So we inverted it. In Compound for Coaches, **you sponsor your clients' seats** — they're included in your plan (10–50 seats depending on tier). Your client downloads the app, connects their bank, and never sees a paywall. You look like the coach who *gives* their clients a professional tool.

What you get back: live visibility. Real transactions, real budget adherence, between sessions — no screenshots, no shared spreadsheets, no "how did the month actually go?"

More on that view next time.

— David

---

## Email 3 — Day 7 · The between-session problem

**Subject:** The 27 days between sessions
**Preview:** Where coaching outcomes are actually decided.

Hi {{first_name}},

A client sees you maybe 60–90 minutes a month. The budget succeeds or fails in the other 27 days — and most coaches are blind for all of them.

The coach dashboard in Compound shows every client's real position: budget vs. actual by category, upcoming bills, drift warnings. You spot the client who's gone quiet AND gone over in week 2 — and send a two-line check-in that saves the month. Clients consistently name that check-in as the reason coaching "worked this time."

Also: session notes live next to the client's numbers, and everything can run under **your branding** — your logo, your practice name (Pro plan).

— David

---

## Email 4 — Day 14 · Method flexibility

**Subject:** Your method, their app
**Preview:** Envelope, zero-based, 50/30/20, pay-yourself-first — or yours.

Hi {{first_name}},

Every coach has a methodology. Most budgeting apps force *theirs*.

Compound ships envelope budgeting, zero-based, 50/30/20, and pay-yourself-first as first-class methods — you set a default for your practice, or choose per client (that's what the fit quiz in your kit maps to). On the Pro plan you can define a fully **custom method**: your buckets, your rules, your color system, pushed to every client you onboard.

The client just sees a clean app that matches what you taught them. You see everyone's progress in one place.

— David

---

## Email 5 — Day 21 · The invitation

**Subject:** Want to see it with your practice's name on it?
**Preview:** 15 minutes, live walkthrough, your questions.

Hi {{first_name}},

Last note in this series. If any of this has been interesting, here's the ask: **15 minutes, live walkthrough** — I'll show the coach dashboard, sponsored seats, and the white-label setup, and you can pressure-test it against how you actually run your practice.

Book here: {{CALENDLY_URL}}

Prefer to poke around solo? Plans and the application are at [makeitcompound.com/coaches](https://makeitcompound.com/coaches) — Starter is $79/mo with 10 sponsored client seats included.

Either way, the kit is yours and I'm glad it's in your practice. Reply to this email anytime — it's really me.

— David
