# Marketing Plan — Demand Generation for Coaches & Consumers

Status: PROPOSED. Drafted 2026-07-11. This is the demand-generation layer that
sits on top of [growth-plan.md](growth-plan.md) — that plan built the machine
(attribution, referral, comparison pages, coach directory, lead magnets, trial,
nurture drip: all SHIPPED 2026-07-07/09); this plan drives traffic and leads
into it. Like the growth plan, this is a planning artifact, not a behavioral
spec.

Design principle: **automate the pipeline, not the send.** Everything here is
built to run as scheduled routines (Claude Code scheduled agents + existing
production crons) that produce *drafts and digests*; a human approves anything
outbound to a named person (per `outreach/README.md` rule #1) or published
under the brand. Bulk/system email (nurture, winback, newsletter) is already
fully automated in-product on Resend and stays that way.

---

## Positioning recap (source of truth, don't restate elsewhere)

- **Primary buyer: financial coaches** — $79/$159/$299/mo, 10/30/50 sponsored
  client seats. Tagline: *"Coach the habit. Compound the results."* (coach
  surfaces only).
- **Secondary buyer: consumers** — Base $9.99/mo / $99/yr, Plus $16.99/mo /
  $169/yr, 14-day card-free trial. Tagline: *"Every dollar, building on the
  last."*
- The coach funnel is also a consumer channel: every coach brings 10–50
  sponsored seats, so one coach close ≈ dozens of consumer activations.
  **When forced to choose, spend the marketing hour on coaches.**

## Copy guardrails (binding on every automated routine below)

Any routine that drafts copy must carry these in its prompt:

1. Naming: "Make It Compound" (company) vs "Compound" (app); never "Make It
   Compound App" / "The Compound App" / "MIC Compound".
2. "Plan Ahead Method" (trademarked) appears in **coach-facing** materials
   only — never client/consumer UI, email, or blog copy (consumer name:
   "Three Buckets").
3. Honesty rules from `app/(main)/compare/data.ts`: product claims must match
   shipped behavior per [competitive-matrix.md](competitive-matrix.md);
   competitor claims hedged with an as-of date; never disparage competitors
   by name.
4. Not-financial-advice: any content touching investing/returns/decisions
   keeps the disclaimer (Sanity `showDisclaimer` defaults true — leave it on).
5. Cold outreach: drafts only, human sends; ≤110 words, one CTA,
   `do_not_contact` is permanent (full rules in
   `outreach/templates/cold-email.md`).
6. Blog/social CTAs point at live routes only: `/coaches/apply`,
   `/coaches/toolkit`, `/signup`, `/tools/*`, `/compare/*` — never the dead
   pre-pivot routes (`/work-with-me`, `/book`, `/courses`, `/free-budget-kit`).

## ESP decision (closes an open question)

Marketing + transactional email is consolidated on **Resend** (Contacts +
Topics + crons) as of 2026-06-23. The old Kit/ConvertKit account is on the
free plan and unused — **do not upgrade it; disconnect it.** All email
automation in this plan runs on the existing Resend infrastructure.

---

## Track A — Coach funnel (primary)

The machine already shipped: `/coaches/toolkit` lead magnet → 5-email Resend
nurture (day 0/3/7/14/21) → Calendly ask; cold outreach tooling in
`outreach/`; public directory `/coaches` + `/c/[slug]` pages. What's missing
is volume in, and three assets.

### A1. Scale the outreach engine (automation: HIGH, human sends only)

Already specced in `outreach/README.md`; the gap is that it runs ad hoc and
the lead list has only ~27 entries. Make the cadence real with two scheduled
Claude Code routines:

- **Weekly (Mon): lead gathering + enrichment.** Target +15–25 qualified
  leads/week into `outreach/leads/coach-leads.json`. Sources: AFC/AFCPE
  directories, coach podcast guest lists, YouTube/Substack finance-coach
  creators, coaches listed on competitor directories. Each lead needs a real
  `personalization_hook` or it doesn't get added.
- **Daily (Tue–Fri): first-touch + follow-up drafting.** Routine writes ≤15
  Gmail drafts/day from `outreach/templates/cold-email.md`, respecting the
  3-touch cap and 75/week ceiling. Founder reviews and sends from the drafts
  folder — 10 minutes/day.
- **Weekly (Fri): pipeline digest.** Routine summarizes lead statuses, reply
  rate, and stale leads into one email/note. Feeds the metrics section below.

### A2. Coach re-engagement sequence — SHIPPED 2026-07-11 (was flagged in
[../re-engagement-email-strategy.md](../re-engagement-email-strategy.md), never built)

Coaches who applied at `/coaches/apply` but never picked a plan are the
warmest list we have. 3 emails (day 3 / day 10 / day 21: "what's blocking
you?" → objection-handling → founder's personal note), same in-product Resend
cron pattern as the coach nurture drip (`lib/marketing/nurture.ts`,
`runCoachNurtureCron`) — fully automated once shipped. ~2–3 dev-days.

**Status: shipped 2026-07-11** — `runCoachReengagementCron` (daily dispatcher),
copy in `outreach/templates/reengagement-sequence.md`, spec in
[../specs/coach-platform.md](../specs/coach-platform.md) §Coach lifecycle
emails (item 4). Fully automated; goes live with the next migrate + deploy
(migration 0135).

### A3. The 60-second demo video — RECORD (blocks the outreach CTA)

`outreach/templates/cold-email.md` offers "want a 60-second video?" as one of
the two allowed CTAs — **that video doesn't exist.** One Loom-style screen
recording of the coach dashboard (client list → one client's budget → the
week's coaching note), hosted on the existing `/coaches/demo` page or YouTube
(`NEXT_PUBLIC_YOUTUBE_CHANNEL_ID` env var already exists). Founder-recorded,
~half a day including retakes. Highest-leverage single material in this plan.

### A4. Coach content pillar — the "For Coaches" blog track

The missing 8th pillar flagged in [../blog-strategy.md](../blog-strategy.md).
Two posts/month drafted by the monthly content routine (Track C): topics like
"How to run a first session with a budgeting client" (repurpose the toolkit
kit content — it's already written), "How many clients can one financial
coach handle?", "Coaching clients through YNAB fatigue". CTA:
`/coaches/toolkit` (soft) or `/coaches/apply` (hard). These double as the
nurture drip's link targets, which currently have thin content to point at.

### A5. Directory flywheel (zero new build)

Every approved coach with a `public_slug` gets an indexable `/c/[slug]` page —
coaches marketing themselves market us. Add one step to coach onboarding
comms: a "share your Compound coach page" email with pre-written social copy
(one template, reused). The referral program (WS-9) already covers the
consumer side of this loop.

## Track B — Consumer funnel (secondary, mostly automated)

Consumer acquisition should cost near-zero founder time: SEO assets are
shipped, referral is shipped, retention emails are shipped. Two gaps:

### B1. Publish the blog (the single biggest consumer gap)

The 12-month calendar, keyword research, and one fully-written pillar post in
[../blog-strategy.md](../blog-strategy.md) have produced **zero published
posts**. Fix via the Track C content engine below. First action: publish the
already-written pillar post ("The Best Family Budget Template for Real
Families") after swapping its dead CTAs for `/signup` +
`/resources` (Family Budget Starter Kit) links — that's an hour of editing,
not a build.

### B2. App-store presence (WS-13 — the one unshipped growth workstream that
gates marketing)

"Budget app" searches happen in the App Store. Screenshots + capture script
exist (`screenshots/`); needed materials are listing copy (title, subtitle,
keyword field, description) and the privacy questionnaire. Listing copy is a
one-time draft-and-review. Everything else in Track B works without this, but
mobile-first consumers are unreachable until it ships.

### B3. Winback copy refresh (small, flagged since 2026-05-25)

**Resolved 2026-07-11 — no rewrite was needed.** The audit found the
production winback sends (cron `src/workers/cron/winback.ts` → the `winback`
case in `src/workers/queue-consumer.ts`) already run brand-voice copy with
`/app/reactivate` CTAs; the stale personal-coach copy lives only in the
never-shipped ConvertKit-era draft in
[../re-engagement-email-strategy.md](../re-engagement-email-strategy.md),
which now records this (resolution note at top). Sending infrastructure
untouched.

## Track C — The automated content engine (feeds both tracks)

One monthly pipeline, run as a scheduled Claude Code routine, replacing the
broken community-listening input with sources that actually work:

1. **Research (automated).** Pull the next calendar slot from
   [../blog-strategy.md](../blog-strategy.md) (consumer) or A4's topic list
   (coach). Web-search for current angle/stats. *Drop Reddit/X/HN scraping —
   the listening routine has been 403-blocked since inception
   (`outreach/listening/`); substitute search over blogs/YouTube/newsletters,
   and treat real user questions arriving via support and the HDYHAU survey
   (WS-1) as the voice-of-customer input instead.*
2. **Draft (automated).** Write the post per the content-brief template in
   blog-strategy.md, guardrails section above baked into the prompt, CTAs
   from the live-routes list only. Create as a **Sanity draft** via the
   Sanity API (`SANITY_API_TOKEN` exists; Studio at `/studio`).
3. **Derivatives (automated).** From the same draft: 3 social posts
   (LinkedIn-first for coach topics), one newsletter blurb for the Resend
   broadcast, and internal-link suggestions into `/tools`, `/compare`,
   `/budgeting-methods`.
4. **Review + publish (human).** Founder reviews the Sanity draft and hits
   publish; ISR picks it up within the hour. Pastes/schedules the social
   posts.

Cadence: 2 posts/month (1 coach, 1 consumer) beats 4 unreviewed ones.
Prerequisite one-time task: **rewrite blog-strategy.md's CTA map for the
coach-first pivot** so the routine never has to guess (~1 hour).

### Social — LinkedIn only, derivative only

Coaches live on LinkedIn; consumers arrive via SEO/referral/app store, not
via a brand social feed. So: a founder LinkedIn presence fed exclusively by
Track C derivatives (no original social strategy, no other platforms until
something demands it). YouTube hosts the A3 demo video and future Looms —
it's a video CDN with search benefits, not a channel to program.

## Track D — Measurement loop (fully automated)

WS-1 shipped attribution capture (UTM + referrer + HDYHAU); testimonials,
referral grants, and email stats all live in D1/Resend. One **weekly
scheduled routine** compiles: signups by source, trial→paid conversion,
coach applications + pipeline stage counts (from A1's digest), nurture/winback
open+click (Resend), top organic pages. Output: one email to the founder.
UTM convention for everything this plan sends:
`utm_source={linkedin|newsletter|outreach|directory}&utm_medium={social|email|referral}&utm_campaign={slug}`.

---

## Materials inventory — what's needed

Already exists (do not recreate): full brand kit (`logo/`, tokens in
`packages/shared/brand.ts`), og-images, lifestyle photos, app screenshots +
capture script, coach PDF pack (intake, first-session agenda, pricing guide,
vs-alternatives), Family Budget Starter Kit, coach toolkit landing + kit
page, cold-email + nurture templates, one fully-written pillar blog post.

To produce, in priority order:

| # | Material | For | Effort | Who |
|---|---|---|---|---|
| 1 | 60-second coach demo video (A3) | Coach outreach CTA | ½ day | Founder records; routine scripts it |
| 2 | Pillar post CTA swap + publish (B1) | Consumer SEO | 1 hr | Founder edit |
| 3 | blog-strategy.md CTA/pillar rewrite (C) | Content engine | 1–2 hrs | Routine drafts, founder approves |
| 4 | Coach re-engagement sequence copy + cron (A2) | Warm coach leads | 2–3 dev-days | Build + copy review |
| 5 | Winback copy refresh (B3) | Consumer retention | ½ day | Routine drafts, founder approves |
| 6 | Brand messaging one-pager (voice, taglines, guardrails §above, boilerplate) | Every routine's prompt | ½ day | Draft once, reuse everywhere |
| 7 | "Share your coach page" onboarding email + social template (A5) | Directory flywheel | 2 hrs | Draft + wire into coach onboarding comms |
| 8 | App Store listing copy + privacy questionnaire (B2) | WS-13 | 1 day | Draft + founder review |
| 9 | LinkedIn founder-profile refresh (C) | Coach social | 1 hr | One-time |
| 10 | Case study (first coach with 5+ active clients) | Coach objection-handling | later | Gated on having the coach |

Homepage testimonials unlock automatically at ≥3 approved rows
(`NEXT_PUBLIC_SHOW_TESTIMONIALS` + floor already enforced) — the
Win-of-the-Week email is already soliciting them; no new material needed.

## Automation schedule (target state)

| Cadence | Routine | Output | Human step |
|---|---|---|---|
| Daily Tue–Fri | Outreach drafting (A1) | ≤15 Gmail drafts | Review + send, ~10 min |
| Weekly Mon | Lead gathering (A1) | +15–25 leads in coach-leads.json | Spot-check |
| Weekly Fri | Metrics digest (D) + pipeline digest (A1) | One email | Read it |
| 2×/month | Content pipeline (C) | Sanity draft + social posts + newsletter blurb | Review + publish, ~30 min |
| Continuous (prod crons, already live) | Coach nurture, winback, onboarding nudge, Win-of-the-Week, weekly digest, milestone celebrations | — | None |
| Continuous (prod cron, after A2 ships) | Coach re-engagement | — | None |

Founder time at steady state: **~1.5–2 hrs/week** (outreach sends + one
publish review + digests), after a ~2-week ramp to produce materials 1–9.

## Sequencing

- **Week 1:** materials 1–3 (demo video, pillar post live, strategy-doc
  rewrite); stand up the daily/weekly outreach routines (A1) — templates and
  guardrails already exist, this is scheduling work, not building.
- **Week 2:** materials 4–7 (coach re-engagement build, winback refresh,
  messaging one-pager, directory-share email); first Track C content run;
  stand up the weekly metrics digest (D).
- **Week 3+:** steady-state cadence; App Store listing copy when WS-13 is
  scheduled; case study when the first qualifying coach exists.

## Success metrics (review in the weekly digest; judge at 60 days)

- Coach: leads gathered/week, first-touch reply rate (target ≥8%), demo calls
  booked/month, coach activations/month.
- Consumer: organic sessions to `/tools|/compare|/blog`, trial starts by
  source, trial→paid rate, referral-attributed signups.
- Engine health: posts published/month (target 2), outreach drafts
  sent/queued ratio, nurture sequence completion + unsubscribe rate (<2%).
