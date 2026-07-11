# Brand Messaging Guide — One-Pager (Material #6)

Paste this file (or its guardrails section, at minimum) into the prompt of
every automated copy routine. Positioning source of truth:
`docs/marketing-plan.md`. Product-claim source of truth:
`docs/competitive-matrix.md`. Visual identity: `logo/BRAND.md`.

## Who we are (naming — binding)

- **Make It Compound** = the company.
- **Compound** = the app.
- Never: "Make It Compound App", "The Compound App", "MIC Compound".
- Signature: `David Larsen · Founder, Make It Compound`.

## Brand voice

Motivational, energetic, approachable — never corporate. Derived from the live
homepage and toolkit copy:

- **Facts, not guesses.** The core promise is visibility: "Walk into every
  session already knowing where your client stands." Lead with the specific
  thing someone can now see or do, not an abstract benefit.
- **Plain and concrete.** Short sentences. Real numbers ("$79/mo, 10 sponsored
  seats included"), real objects ("screenshots", "stale spreadsheets"), no
  jargon ("leverage", "empower", "holistic" are out).
- **Honest founder register.** We are a new product and David writes
  personally. Never fake scale, traction, or familiarity. "I built this" beats
  "we're revolutionizing."
- **Warm to the client, useful to the coach.** Consumer copy encourages
  ("Every dollar, building on the last"); coach copy respects their time and
  practice ("Coaches skim on phones between sessions").
- **Trust is stated precisely.** Security claims are specific (read-only
  access, AES-256-GCM, Plaid, revoke anytime, access log) — never vague
  ("military-grade", "100% safe").

## Taglines (never swapped)

| Tagline | Audience | Where allowed |
|---|---|---|
| *"Every dollar, building on the last."* | Consumer (default) | Every surface a consumer sees: marketing site, app, consumer emails, PDFs, app-store copy. `copy.tagline`. |
| *"Coach the habit. Compound the results."* | Coach | Every surface whose **recipient** is a coach: coach outreach, coach emails, `/coaches*` + `/for-coaches` footers, coach PDFs. `copy.taglineCoach`. |

The rule is by recipient, not topic: an email a *client* receives about their
coach keeps the consumer tagline. Mixed surfaces (auth emails, login screens)
stay on the consumer default.

## Elevator pitch (25 words)

> Compound is the budgeting app built for financial coaches: clients connect
> their banks, coaches see real numbers between sessions, and every session
> starts with facts.

## Coach pitch (50 words)

> Compound gives financial coaches a live, read-only view of every client's
> budget, transactions, and goals — plus encrypted session notes, action
> items, in-app messaging, and an AI pre-session brief. Flat plans from
> $79/month include sponsored client seats, so your clients never pay for the
> software. Coach the habit. Compound the results.

## Consumer pitch (50 words)

> Compound connects to your bank, sorts every transaction automatically, and
> shows exactly what's safe to spend. Pick the budgeting style that fits —
> envelope, zero-based, 50/30/20, and more — set goals, pay down debt, and
> share one budget with your household. Fourteen-day free trial, no card
> required. Every dollar, building on the last.

## Boilerplate paragraph

> Make It Compound is the company behind Compound, the budgeting app built for
> financial coaches and the families they serve. Clients connect their banks
> and budget in a full-featured app; coaches get a live, read-only view of
> every client's real numbers between sessions, with encrypted session notes,
> messaging, and flat-rate plans that sponsor their clients' seats. Compound
> also works solo, as a complete budgeting app for individuals and households.
> Learn more at makeitcompound.com.

## Guardrails (binding on every routine)

1. **Naming:** "Make It Compound" (company) vs "Compound" (app) — see above.
2. **"Plan Ahead Method" is trademarked and coach-facing only.** It may appear
   in coach outreach, coach emails, coach pages, and coach materials — never
   in client/consumer UI, consumer email, app-store copy, or blog posts. The
   consumer-facing name for the method is **"Three Buckets"**.
3. **Honesty rules** (from `app/(main)/compare/data.ts`): every product claim
   must match shipped behavior per `docs/competitive-matrix.md`. No vaporware,
   no "coming soon" framed as shipped. Notable current truths: the mobile app
   is **not yet in the App Store**; white-label branding = the coach's logo on
   client-facing reports/PDFs (not a custom domain or fully themed app); there
   are no published testimonials yet.
4. **Competitors:** hedge every competitor claim with an as-of date ("as of
   July 2026") and a check-their-site pointer; acknowledge trademarks; never
   disparage a competitor by name. Compare on facts (pricing model, features),
   not adjectives.
5. **Not financial advice:** no copy promises returns, outcomes, or specific
   financial results ("get out of debt in 6 months" is out; "see where every
   dollar goes" is in). Content touching investing/returns/decisions keeps the
   disclaimer — Sanity `showDisclaimer` defaults true, leave it on.
6. **Live CTA routes only:** `/coaches/apply`, `/coaches/toolkit`,
   `/coaches/demo`, `/signup`, `/pricing`, `/tools/*`, `/compare/*`,
   `/c/[slug]` (approved coaches). Never the dead pre-pivot routes:
   `/work-with-me`, `/book`, `/courses`, `/free-budget-kit`.
7. **Cold outreach:** drafts only, a human sends; ≤110 words, one CTA;
   `do_not_contact` is permanent (full rules in
   `outreach/templates/cold-email.md`).
8. **Pricing facts (as of 2026-07):** coach $79/$159/$299 per month with
   10/30/50 sponsored client seats included ($10/seat/mo overage), 34-day
   trial once approved (card required, no charge until it ends); consumer Base
   $9.99/mo or $99/yr, Plus $16.99/mo or $169/yr, 14-day card-free trial.
   Verify against `app/(main)/_home/pricing-constants.ts` + `lib/coach/plans.ts`
   before publishing.

## Do / Don't

| Do | Don't |
|---|---|
| "Compound, the budgeting app built for financial coaches" | "The Compound App" / "MIC Compound" |
| "See your client's real numbers between sessions" | "Revolutionize your coaching practice" |
| "Three Buckets" in anything a consumer reads | "Plan Ahead Method" outside coach-facing materials |
| "vs. YNAB's ~$14.99/mo as of July 2026 — check ynab.com" | Uncited or undated competitor pricing; mocking a competitor |
| "Read-only access — clients can revoke it anytime" | "Total control over your clients' finances" |
| "Build the habit of checking your budget weekly" | "You'll save $500/month" or any promised outcome |
| CTA → /coaches/apply, /signup, /tools/budget-method-quiz | CTA → /work-with-me, /book, /courses, /free-budget-kit |
| Consumer tagline on consumer surfaces, coach tagline to coach recipients | Swapping taglines, or the coach tagline in a client email |
