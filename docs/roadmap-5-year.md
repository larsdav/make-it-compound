# Make It Compound — 5-Year Product Roadmap (2026 H2 → 2031 H1)

Status: PROPOSED (planning artifact, not a behavioral spec). Drafted 2026-07-07,
the day prod signups opened. Like [growth-plan.md](growth-plan.md), when an item
ships its behavior gets documented in the matching `specs/` file and its row
here gets a status update.

Companion docs this plan builds on (it does not restate them):

- [growth-plan.md](growth-plan.md) — the committed next ~10–14 weeks (WS-1…WS-14).
  This roadmap treats that plan as **Year 1, Quarters 1–2**.
- [scale-roadmap.md](scale-roadmap.md) — data-tier scaling. Its stages are
  **trigger-driven, not calendar-driven**; this roadmap places them at the
  *earliest plausible* year and they slide freely.
- [competitive-matrix.md](competitive-matrix.md) — the gap list (mobile store
  launch, firm accounts) that seeds Years 1–2.
- [firm-accounts-design.md](firm-accounts-design.md) — the largest single
  Year-2 build.

---

## 1. Capacity model (how much can actually get done)

The roadmap is sized against **effective feature dev-days**, computed with the
standard industry discounts rather than optimistic calendar math.

### The per-engineer arithmetic

| Step | Industry standard | Value |
|---|---|---|
| Gross work year | 52 weeks × 5 days | 260 days |
| − PTO, public holidays, sick | ~15% (US SaaS norm: 15 PTO + 11 holidays + sick) | ≈ 220 working days |
| × Focus factor | 0.6–0.7 (Scrum planning norm: meetings, context switches, code review, email) | ≈ 140 focused days |
| − KTLO / maintenance / support reserve | 20% in year 1 → 40% by year 5 (industry: mature products consume 30–50% of eng time in maintenance) | see table below |
| − Interrupt buffer (incidents, security patches, store-review churn, dependency upgrades) | 15–20% of what remains | see table below |

### Founder-specific discounts

This is (today) a **solo-founder** product. Two adjustments to the standard model:

1. **Non-engineering founder load.** Support, sales/coach outreach, marketing,
   accounting, store/compliance admin. Industry pattern for a post-launch solo
   founder: this grows from ~25% of time at launch to ~40%+ as the user base
   grows — it is the strongest argument for the hiring line in §2.
2. **AI-assisted throughput.** This repo is demonstrably built with heavy
   agentic tooling (spec-driven, fleet audits). Rather than inflate raw
   velocity with a speculative multiplier, the model keeps *days* honest and
   assumes AI assistance is what makes one person's day equal roughly one
   traditional small-team day on well-specified work. Where a workstream is
   research/design/decision-heavy (firm accounts, free tier, payments v2), no
   AI multiplier applies — those are calendar-bound by thinking and external
   feedback, not typing.

### Net feature capacity per year

Two staffing scenarios. **Scenario B is the planning baseline**; every year's
plan below marks its *cut line* — what survives if Scenario A (solo forever)
is reality.

| Year | Period | Scenario A: solo | Scenario B: hire eng #1 mid-Y2, eng #2 early-Y4 | KTLO % assumed |
|---|---|---|---|---|
| Y1 | 2026 H2–2027 H1 | ~105 feature days | ~105 | 20% |
| Y2 | 2027 H2–2028 H1 | ~90 | ~150 (founder 85 + 0.5×new hire 65) | 25% |
| Y3 | 2028 H2–2029 H1 | ~80 | ~190 | 30% |
| Y4 | 2029 H2–2030 H1 | ~70 | ~260 (3 eng, founder increasingly non-coding) | 35% |
| Y5 | 2030 H2–2031 H1 | ~65 | ~280 | 40% |

Worked example (Y1 solo): 220 working days × 0.65 focus = 143 → −20% KTLO =
114 → −15% interrupt buffer ≈ **~97–105 feature days**. Rule of thumb used
throughout: **a "week" of estimated effort = 5 feature days**, and every
estimate below already includes its spec/doc/mobile-parity/REST-mirror tax
(the cross-cutting obligations in growth-plan.md §Cross-cutting apply to every
item and historically add ~25–30% — the estimates are quoted *after* that tax).

**Planning discipline:** each year is planned to ~80% of modeled capacity.
The unplanned 20% is not slack — history says it gets consumed (the 0077
CHECK bug, the NOTIF-1 dev-email leak, the mobile captcha incident were all
real, unplanned, multi-day burns).

---

## 2. Hiring line (when Scenario B triggers)

Not a date — a trigger, same philosophy as the scale roadmap:

- **Eng #1** when *either* MRR sustains ≥ ~$15k (≈1,500 consumer subs or
  ~60 coach subs mixed) *or* founder support load exceeds ~2 h/day for a
  month. Expected mid-Y2 if the growth plan works.
- **Eng #2 (or first support/success hire — decide by load shape)** at
  ~50–100k MAU, which is also scale-roadmap Stage 1 territory. If support
  tickets dominate, hire success, not eng — it returns more feature days.

---

## 3. Year 1 — 2026 H2 → 2027 H1: "Launch, measure, convert" (~85 of 105 days planned)

Theme: the product is feature-complete for its category (competitive matrix);
Year 1 is distribution, conversion, and the two known category gaps.

### Q1–Q2 (committed — this is the growth plan, restated as line items)

| Item | Est. | Source |
|---|---|---|
| Growth plan Phases 1–2 remainder (WS-13 app-store submission is the big one; WS-8 demo, WS-12 CSV importer polish) | ~15 d | growth-plan.md |
| **Mobile app LIVE in both stores** (WS-13 + review churn buffer) | in above | Competitive matrix blocker #1 |
| WS-9 referral program | ~12 d | growth-plan.md Phase 3 |
| WS-14 Compound Wrapped (build Oct–Nov, ship late Dec) | ~12 d | growth-plan.md Phase 4 |

### Q3–Q4 (new commitments)

| Item | Est. | Rationale |
|---|---|---|
| **Firm accounts v1** (multi-advisor seats, owner visibility, shared roster) — *design doc + founder decisions first, then build* | ~20 d | Competitive matrix blocker #2; unlocks Monarch-for-Professionals/eMoney displacement; largest revenue-per-build item on the board |
| Programmatic SEO wave 1 (per-method landing pages, glossary, blog category pages) | ~8 d | growth-plan Phase 4 placeholder; compounding asset |
| Attribution-driven funnel fixes (whatever WS-1 data says — pricing page, onboarding drop points) | ~8 d | First time funnel is measurable; highest-leverage unknown |
| Coach affiliate/rev-share **decision** (build only if WS-1 shows coach-page signups) | 0–8 d | growth-plan D3 deferral comes due |
| Store-review + release-train hardening (EAS update cadence, staged rollouts, crash triage loop) | ~5 d | Mobile is now a second production surface; the KTLO % assumption depends on this landing |

**Cut line (solo, things slip, keep in this order):** stores live → referral →
firm accounts design → Wrapped → firm accounts build. Programmatic SEO and
affiliate slide to Y2 without damage.

**Explicit non-goals for Y1:** free tier (WS-8b — decided off the table),
multi-aggregator, any scale-roadmap infrastructure (Stage 0 seam only, already
landed), coach payments v2 (money movement).

### Year 1 acquisition model — the road to the first 100 customers

Starting point (2026-07-07): 0 customers, signups just opened, card-free
14-day trial, SEO assets shipped this week (calculators, `/compare/*`, public
`/coaches` directory), referral not yet live, mobile not yet in stores, no
paid acquisition, no pre-existing audience. Cold start.

**Funnel arithmetic (industry benchmarks):**

| Stage | Benchmark | Implication |
|---|---|---|
| Visitor → trial | 2–5% | High end only on high-intent traffic ("Mint alternative" searches) |
| Trial → paid | ~25% (card-free/opt-in norm, 15–30% band) | The D1 card-free decision trades rate for volume: ~4 trials per customer |
| Net visitor → paying | ~0.5–1.5% | 100 consumers ≈ **7,000–20,000 cumulative targeted visitors** |

New-domain SEO pays out in months 4–9, not weeks — organic-only, 100
consumers lands around **month 9–15**. The compressor is the **coach
channel**: one Growth coach sponsors up to 30 client seats, so 3–4 coaches ≈
100 end users *and the coach pays* ($159/mo). Founder-led sales to an
enumerable niche doesn't wait on Google. Realistic velocity: **1–3 closed
coaches/month** for the first six months, treated as a real part-time job
(this is the founder non-eng load in §1 — expect ~40–50% of founder time on
distribution in Q1, not the steady-state 25%; let Phase-3 build items slide
to pay for it).

**Milestones (blended base case):**

| Milestone | Timeline | Primary driver |
|---|---|---|
| First 10 | weeks 2–8 | Hand-to-hand: network, 2–3 coaches from direct outreach, community posts. Zero from SEO |
| First 25 | months 2–4 | Coach clients compounding; first search trickle; **stores live** (removes objection #1) |
| First 50 | months 4–7 | SEO paying; referral live (WS-9); 5–8 coaches |
| **First 100** | **months 6–12** (base ≈ 8–9) | Month 12+ if organic-only; month 6–8 if coach outreach works |
| First 100 **coaches** | months 24–36 | ≈$12–20k coach MRR — this is the §2 eng-hire trigger firing (a Y2–Y3 outcome) |

**Compression levers, in leverage order:** (1) founder-led coach sales
starting immediately — playbook in
[coach-outreach-playbook.md](coach-outreach-playbook.md); (2) pull WS-13
(app stores) as early as possible — "no mobile app" is the first objection on
both sides; (3) distribute the `/compare/*` content into Mint/YNAB-refugee
communities directly in months 1–4 while the indexed versions age into
rankings. Measure all of it through WS-1 attribution — the quarterly review
(§10) replaces these benchmarks with observed funnel numbers as soon as they
exist.

---

## 4. Year 2 — 2027 H2 → 2028 H1: "The coach moat, deepened" (~120 of 150 days planned; solo cut ≈ 75)

Theme: the consumer product defends; the coach platform is where no competitor
follows. Spend the year making Compound the default operating system for
independent financial coaches.

| Item | Est. | Notes |
|---|---|---|
| **Firm accounts v2** — roles/permissions, client reassignment, firm-level compliance export, firm billing (seat quantities via existing Paddle quantity pattern) | ~20 d | Follows v1 feedback; eMoney-displacement pitch needs this |
| **Coach payments v2** — from track-only invoicing to *facilitated* payments (hosted pay links via a PSP under the existing provider abstraction; Compound still never touches funds — stay out of money-transmitter scope) | ~15 d + legal review | Gated on v1 demand signal (`/coach/payments` usage). CLAUDE.md "no on-site payment processing" stays true: facilitation ≠ processing; revisit that line explicitly before build |
| **Coach practice analytics** — retention/outcome dashboards across roster (client net-worth delta, debt-payoff velocity attributable to coaching), exportable for the coach's own marketing | ~10 d | Turns the compliance/audit moat into a *sales* asset for coaches |
| Coach directory SEO buildout — indexable specialty/location facet pages, review/testimonial capture on `/c/[slug]` | ~8 d | Directory is the acquisition flywheel for the B2B side |
| **Plus-tier expansion pack** — pick 2 of: cash-flow scenario planner ("what if I…"), tax-lot-aware investment views, bill negotiation insights, custom report builder | ~15 d | Plus attach-rate is the consumer ARPU lever; choose by Y1 analytics |
| Mobile v2 polish — tablet/iPad layouts *if analytics show demand* (parity-gaps row), widget(s) (safe-to-spend home-screen widget), App Intents/Siri shortcut | ~12 d | Widgets are the highest-retention mobile surface per industry data |
| Scale Stage 1 *if triggered* (~50–100k MAU): D1 read replication on core, AI-categorization cache hit-rate push to 95%+, fan out remaining batch jobs | ~8 d | Trigger-driven; budget reserved, not committed |
| Data & trust: SOC 2 **Type I → Type II window starts** (the readiness pack exists in `compliance/soc2/`) | ~8 d eng + auditor calendar | Firms ask for it; sales unblocked for RIAs. Auditor cost is a cash decision, eng cost is evidence automation |

**Cut line (solo):** firm v2 → Plus expansion (1 feature, not 2) → coach
analytics. Payments v2, widgets, SOC 2 slide.

---

## 5. Year 3 — 2028 H2 → 2029 H1: "Platform & durability" (~150 of 190 days planned; solo cut ≈ 65)

Theme: open the edges (API, integrations), start the data-tier moves *before*
they're urgent, and internationalize the first beachhead.

| Item | Est. | Notes |
|---|---|---|
| **Public API + Zapier/Make integration** for coaches (read-scoped tokens, per-coach rate limits, webhook subscriptions) | ~20 d | The REST mirror surface already exists mobile-scoped; productizing it is mostly authz, docs, and rate-limit hardening. Competitive matrix lists this as a known later-gap |
| **Scale Stage 2** (trigger: core 8 GB warn / hundreds of k MAU): R2 Iceberg analytics tier via Pipelines, long-range reports on R2 SQL, begin Postgres dual-write behind `ledgerForUser` | ~20 d | Per scale-roadmap.md — additive and reversible; doing it a year early is cheap insurance, doing it late is an incident |
| **Multi-aggregator fallback** (MX or Finicity behind a `getAggregator()` abstraction mirroring `getBillingProvider()`) | ~15 d | The single-Plaid dependency is the biggest availability + unit-economics risk by Y3 volume; also the Plaid-contract negotiation lever the scale roadmap calls for |
| **Canada launch** (first i18n: currency/locale plumbing, Plaid CA coverage, tax-summary CA variant, legal/privacy sweep — PIPEDA) | ~18 d | Closest-fit market: same aggregator, same language, YNAB/Monarch under-serve it. A *beachhead*, not generic i18n — no translation infra yet |
| Household v2 — per-seat household pricing (the durable fix CLAUDE.md notes for `PLAID_MAX_HOUSEHOLD_ACCOUNTS`), teen/allowance accounts building on the existing share-link | ~12 d | Converts today's hard cap + breakeven backstop into a revenue line |
| AI advisor v2 — from summaries to *plans*: method-aware multi-step action plans with progress tracking, coach-reviewable before client sees them (human-in-the-loop keeps it out of advice-regulation territory) | ~15 d | Differentiator nobody in the category has; the coach-review loop is the defensible part |
| ISO 27001 **certification audit** (ISMS already documented in `compliance/iso27001/`) | ~6 d eng + auditor | Pairs with SOC 2 Type II completing this year |

**Cut line (solo):** Stage 2 (if triggered — never cut a fired trigger) →
multi-aggregator → public API. Canada and AI advisor v2 slide.

---

## 6. Year 4 — 2029 H2 → 2030 H1: "Scale for real" (~200 of 260 days planned; solo cut ≈ 55)

Theme: the ~1M-user data-tier flip, the firm/enterprise motion, and paying
down the cost curve.

| Item | Est. | Notes |
|---|---|---|
| **Scale Stage 3** (trigger: 9.5 GB shard alarm / ~1M users): flip `ledgerForUser` to Postgres+Hyperdrive, online backfill, `audit_log` → Iceberg | ~30 d | The big one. De-risked by Stage 2's dual-write; per-bucket pattern in the sharding runbook. Freeze feature work on the ledger surface during the flip window |
| **Enterprise coach tier** — SSO (SAML/OIDC) for firms, custom data-retention terms, DPA automation, audit-log export API, uptime SLA | ~20 d | This is what $500+/mo eMoney seats actually buy; SOC 2 Type II + ISO cert from Y2–Y3 are the entry ticket |
| **White-label v2** — coach-branded client app theme (colors/logo through the existing token system), custom email from-domain per firm | ~15 d | Competitive matrix flagged full white-label as the post-beta upsell; token architecture makes theming tractable |
| Cost-curve program — Plaid enterprise contract (≈$1.2M/mo exposure at 1M users per scale-roadmap), `merchant_intelligence` hit-rate ≥97%, Workers AI → dedicated inference eval, Resend/Supabase enterprise tiers | ~15 d eng + founder negotiation time | The margin work that makes Y5 possible; contracts run parallel to eng |
| UK launch (second market: Open Banking aggregator via the Y3 abstraction, GBP, FCA-perimeter legal review) | ~18 d | Only if Canada validated the playbook; the aggregator abstraction is what makes this ~18 d instead of ~40 |
| Consumer delight wave — credit-score monitoring partner integration, insurance/net-worth "gaps" checkup, shared goals across households (couples with separate finances) | ~20 d | Chosen by Y3 cancel-survey + missing_feature data, not by this doc |

**Cut line (solo — honestly, Scenario A is not viable this year if Stage 3
fires):** Stage 3 → cost-curve → enterprise tier. Everything else slides.

---

## 7. Year 5 — 2030 H2 → 2031 H1: "Compound the moat" (~220 of 280 days planned)

Theme: multi-region durability, the intelligence layer as the product, and
optionality for whatever Y4 revealed. Deliberately the least-specified year —
a 5-year-out feature list is fiction; a 5-year-out *posture* is not.

| Item | Est. | Notes |
|---|---|---|
| **Scale Stage 4** (as triggered): Postgres horizontal scale (Citus/replicas), multi-region active-active, dedicated vector DB if Vectorize limits bite | ~30 d | Per scale-roadmap.md |
| **Proactive financial intelligence** — the daily surfaces (safe-to-spend, anomaly, forecast) unified into an agentic layer that watches, simulates, and proposes (always human-approved; coach-reviewable for coached clients) | ~30 d | The endgame of the AI surface inventory; every primitive (forecast, anomaly, methods, briefs) already exists as an input |
| Coach marketplace maturity — booking-native (v1 embed → native availability/booking if demand proved), outcome-based directory ranking, coach certification/education track | ~25 d | Directory → marketplace is the B2B2C endgame |
| EU entry decision (GDPR posture largely paid by ISO/SOC work; VAT via Paddle MoR already solved; aggregator coverage is the gate) | decision + ~20 d if go | Third-market call made on Y4 data |
| Platform renewal budget — Expo/Next/Workers major-version migrations, design refresh, accessibility audit (WCAG 2.2 AA formal pass) | ~25 d | By Y5 the 2026 stack is 4–5 years old; scheduled renewal beats forced migration |

---

## 8. Standing tracks (every year, funded off the KTLO reserve — never "roadmap items")

These are why the KTLO % climbs from 20% → 40%; listing them so nobody
mistakes the reserve for slack:

1. **Security & compliance cadence** — quarterly access reviews, annual
   pen-test (from Y2), dependency/`npm audit` discipline, ISMS surveillance
   audits after certification.
2. **Store release trains** — mobile submission churn, OS-version deadlines
   (each new iOS/Android target SDK ≈ 2–5 days, every year, forever).
3. **Aggregator/API churn** — Plaid product migrations, Paddle API versions,
   Supabase/Workers platform changes.
4. **Data lifecycle ops** — archival sweeps, retention verification,
   restore-from-backup drills (per RUNBOOK).
5. **Spec/doc integrity** — the "docs never lag code" contract is itself a
   permanent tax already priced into every estimate.

---

## 9. What this plan deliberately does NOT do

- **No dates on scale stages** — they fire on triggers (D1 GB warnings, MAU
  bands) per scale-roadmap.md. If growth is slower, that capacity converts to
  more product work; if faster, product slides. Either is fine; pretending to
  know which is not.
- **No revenue projections** — capacity is modeled on time, and the only
  revenue-coupled variables are the two hiring triggers (§2).
- **No feature specified past ~24 months at build-level detail.** Y3–Y5 items
  are direction + budget envelopes; each gets its own design doc (the
  firm-accounts-design.md pattern) within 2 quarters of its start.
- **Out-of-scope list stays honored** unless explicitly re-decided in this
  file: on-site payment *processing* (Y2's facilitated payments must re-argue
  this line before build), custom course platform, SMS MFA.

## 10. Review cadence

- **Quarterly**: mark shipped/slipped rows, re-check the two hiring triggers
  and any scale triggers, re-plan the next two quarters only.
- **Annually** (each July, on the signup-launch anniversary): re-derive the
  capacity table from actuals — replace the assumed focus factor and KTLO %
  with last year's measured values. The model is only honest if it eats its
  own telemetry.
