# Coach Outreach System

> **⚠️ 2026-07-13 migration: the lead pipeline now lives in HubSpot, not this
> directory.** Leads are Contacts + Deals in the HubSpot "Coaches" pipeline
> (stages Identified / Contacted / Replied / Call Booked / Trial Started /
> Founding Cohort / Not a Fit; touch history in the `outreach_log` contact
> property). `leads/coach-leads.json` is a **frozen pre-migration archive** —
> never read it for pipeline state or report activity from it. Templates and
> the other subdirectories below are still live.

Operational home for the Compound for Coaches acquisition funnel. Nothing in
this directory ships to production — it is founder tooling. (The lead-magnet
landing page lives in the app at `/coaches/toolkit`.)

## The funnel

```
Gather leads → Enrich/qualify → Personalized first-touch → Nurture → Demo → Close
  (weekly       (same run)        (auto-DRAFTED daily,      (email     (you)
   routine)                        YOU review + send)        sequence)
```

**Rule #1: no fully-automated cold sends.** The daily routine writes Gmail
*drafts* only. A human reviews and sends every cold email. This protects
deliverability, keeps CAN-SPAM compliance trivial (real sender, real identity,
honored opt-outs), and coaches — a trust profession — respond far better to
mail that reads human because it was human-approved.

## Files

| File | Purpose |
|---|---|
| `leads/coach-leads.json` | **ARCHIVED 2026-07-13** — pre-migration snapshot only. The living pipeline is in HubSpot (see banner above). |
| `templates/cold-email.md` | 3-touch cold sequence templates + personalization rules the draft routine follows. |
| `templates/nurture-sequence.md` | 5-email nurture copy — implemented in-product on Resend (see the note at its top). |
| `listening/` | Community-listening digests + `seen.json` dedup state (M/W/F routine). |
| `content/` | SEO blog-post drafts + `topics-done.json` (Tuesday routine; founder publishes to the CMS by hand). |
| `backlinks/prospects.json` | Directory/listicle prospects + prepared submissions (Thursday routine; founder executes). |
| `reviews/` | App-store review monitor state (routine ships disabled until store launch). |

Growth scorecards land in `reports/growth/`, competitor briefs in
`reports/competitors/` (repo root — they aren't outreach artifacts).

## Lead statuses

`new` → `drafted` (touch 1 drafted) → `contacted` (touch 1 sent) →
`followup_1` / `followup_2` → then one of:
`replied` · `demo_booked` · `customer` · `not_interested` · `parked`
(no response after 3 touches) · `do_not_contact` (asked to opt out — never
re-add; honor immediately).

## Cadence

- **Weekly (gather):** research routine finds 20–40 new coaches across the
  four segments (AFC/AFCPE, Ramsey-trained, independent creators
  1k–50k followers, competitor-tool users), enriches each with a
  personalization hook, appends to `coach-leads.json` with `status: "new"`.
  Public sources only; respect site terms; prefer published business emails.
- **Daily (draft, weekdays):** takes up to 15 leads due for a touch
  (new leads → touch 1; `contacted` +4 days → touch 2; +9 days → touch 3),
  writes personalized Gmail drafts per `templates/cold-email.md`, updates
  statuses, and flags any replies found in the inbox.
- **You, each morning (~5 min):** open Gmail drafts, spot-check, send.
  Reply to interested leads with the Calendly link.

## Volume guardrails

Max 15 cold drafts/day, 75/week, 3 touches per lead ever. If reply rate over
a 2-week window drops below 3%, stop and rework the templates instead of
raising volume.

## Metrics that matter (weekly)

sent → reply % → demos booked → coach applications → paying coaches.
2–4 demos/week is on-track; first paying coach expected within ~3–4 weeks of
consistent sending.
