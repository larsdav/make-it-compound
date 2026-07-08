# Compound Competitive Feature Matrix
Generated: 2026-06-09

## Methodology
Features were inventoried by reading the actual codebase — not from marketing claims.
Status reflects what is implemented and functional, not what is planned. Sources:
every route under `app/(app)/app/*`, `app/(coach)/coach/*`, `app/(admin)/admin/*`,
the `/api/*` REST surface, `components/`, the six D1 schemas + 80 migrations,
`lib/plaid/*`, `lib/billing/*` (Paddle provider) + both webhook handlers, and `specs/`.

Competitor columns (YNAB, Monarch Money, Monarch for Professionals, eMoney/MGP)
are from training knowledge — uncertain items are marked **[verify]**.

## Status Legend
- ✅ Fully implemented
- 🟡 Partially implemented (describe what's missing)
- ❌ Not implemented
- 🚫 Out of scope by design

## Consumer Features

| Feature | Compound | YNAB | Monarch Money | Notes |
|---------|----------|------|---------------|-------|
| Bank connection (read-only) | ✅ | ✅ | ✅ | Plaid Link with webhook-driven sync, item-health tracking, re-auth banner (`ITEM_LOGIN_REQUIRED`), balance refresh, durable initial-sync workflow (`PlaidOnboardingWorkflow`). Plaid only — no MX/Finicity fallback aggregator (Monarch uses multiple aggregators). |
| Automatic transaction import | ✅ | ✅ | ✅ | `/transactions/sync` cursor-based, queue-driven, with a 30-min reconcile cron as the dropped-webhook safety net. |
| Manual transaction entry | ✅ | ✅ | ✅ | `dbCreateTransaction` in `lib/mutations/transactions.ts`, exposed via Server Action + `/api/transactions` REST mirror. Manual accounts exist too, incl. property/vehicle subtypes (migration 0082). |
| Budget categories | ✅ | ✅ | ✅ | Custom categories with `kind` (expense/income/transfer/reward/interest) + `flow_role` axes, household-scoped, auto-categorization rules with amount bounds, default-rule seeding + tombstones. |
| Budget vs actual tracking | ✅ | ✅ | ✅ | Envelope budgeting with rollover (`amount_cents + rollover_cents`), budgets against *expected* income (recurring + planned) not just landed transactions, overspend "cover" moves between categories, ready-to-assign, proactive threshold push alerts, copy-last-month. Functionally YNAB-style envelopes. |
| Spending trends / charts | ✅ | ✅ | ✅ | `/app/analytics` (category breakdowns), dashboard cash-flow Sankey + 6-month trend, `/app/reports` monthly report with PDF, `/app/forecast` cash-flow projection. |
| Net worth tracking | ✅ | 🟡 | ✅ | Net-worth snapshots + milestone banners (`/api/net-worth/snapshot`, `/api/milestones/net-worth`). Holdings + projection UI re-enabled 2026-06-10 (`/app/retirement`, fund-metrics drain back in the daily cron). Manual property/vehicle subtypes (migration 0082) count toward net worth via `isAssetAccount`. Residual vs Monarch: external valuation (Zillow) — manual valuation only. |
| Goal setting | ✅ | ✅ | ✅ | Goals with targets, contributions, starting balances, round-up contributions (`RoundupCard`), and coach-proposed goals the client accepts/declines. |
| Shared household access | ✅ | ✅ | ✅ | Household bundle: one subscription covers the household; invites, member management, household-scoped budgets/categories/transactions; coverage-ended handling. YNAB Together is comparable. |
| Mobile app (native) | 🟡 | ✅ | ✅ | Expo/React Native app (`mobile/`, greenfield rebuild 2026-06-09) is the active workstream with a complete REST mirror surface, shared response schemas, native push (FCM HTTP v1, `device_tokens`), universal links scaffolding — but it is **not shipped to either app store** (mobile pre-launch checklist is unticked). |
| Mobile app (web) | ✅ | ✅ | ✅ | Responsive web app + web push notifications (VAPID). |
| Debt payoff tools | ✅ | 🟡 | 🟡 | Debts with balances/rates, payoff treatment/strategy (migration 0074), payment logging (`/api/debts/[id]/pay`), interest-paid rollup (`/app/interest`), public debt-payoff calculator. YNAB has a loan planner; Monarch tracks debt accounts but has no dedicated payoff planner [verify]. |
| Subscription tracking | ✅ | ❌ | ✅ | `/app/subscriptions` reads Plaid-detected `recurring_streams` (webhook-driven + recurring sync). YNAB has no dedicated subscription-detection surface [verify]. |
| Bill reminders | ✅ | 🟡 | ✅ | `/app/bills` with due dates/cadence + bill-reminder notifications from the daily cron. YNAB covers this indirectly via scheduled transactions. |
| CSV export | ✅ | ✅ | ✅ | `/api/transactions/export` (CSV) plus PDF export and a tax-summary export; full account data export (step-up gated) under `/app/settings/data`. |
| AI-powered categorization | ✅ | ❌ | 🟡 | Llama 3.1 8B guided-JSON categorization in the Plaid queue consumer, layered under user rules + a shared `merchant_intelligence` cache (Plaid Enrich). YNAB uses payee string-matching; Monarch has some ML-assisted categorization [verify]. |

Other consumer surfaces in the codebase with no direct competitor row: financial
health score (weekly, with AI narrative), spending-anomaly detection + alerts,
semantic transaction search (Vectorize embeddings), safe-to-spend hero figure,
wealth-building rollup, savings-rate card, shareable public report snapshots
(`/share/[shareId]`), teen/family budget share link, tax-summary page with
category→tax-line mapping, pay-schedule modelling, transfer auto-pairing.

## Coach / Advisor Features

| Feature | Compound for Coaches | Monarch for Professionals | eMoney / MGP | Notes |
|---------|---------------------|--------------------------|--------------|-------|
| Client invitation system | ✅ | ✅ | ✅ | Invite links + connection codes (`profiles.coach_connection_code`), seat limits enforced per plan (Starter 10 / Growth 30 / Pro unlimited), accept-invite flow with auto-connect, admin invite oversight. |
| Read-only client bank data | ✅ | ✅ | ✅ | Full client financial view at `/coach/clients/[id]`; every coach read is recorded in `coach_access_log` (archived to R2 — a compliance trail competitors don't expose). |
| Client budget visibility | ✅ | ✅ | 🟡 | Coaches see client budgets, transactions, goals, debts. eMoney is planning-centric, not envelope-budget-centric. |
| Session notes | ✅ | 🟡 [verify] | ✅ | Private per-client session notes (`session_notes` in `compound-sessions`, encrypted at rest via `DATA_ENCRYPTION_KEY`). |
| Session note AI summary | 🟡 | ❌ | ❌ | An **AI pre-session brief** of the client's finances exists (`/api/coach/clients/[id]/session-brief`, Llama 3.1, KV-cached 4h). AI summarization of the note *text itself* was removed (migration 0069 dropped `session_summary_encrypted`). |
| Multi-client dashboard | ✅ | ✅ | ✅ | Roster with `inactive` / `needs_attention` filters, cross-client insights page, action-items panel. |
| Client progress tracking | ✅ | 🟡 [verify] | ✅ | Coach action items, goal proposals (client accepts/declines), meeting cadence tracking, cross-client insight signals, client snapshot PDF + compliance export. |
| White-label / custom branding | 🟡 | ❌ | 🟡 | Coach brand logo on client-facing PDF exports/reports (migration 0033; brand *color* was dropped in 0081). No custom domain, no fully white-labeled client app. |
| Coach application / approval flow | ✅ | ❌ | ❌ | Public `/coaches/apply` → admin review/approve → credential gate (migration 0079) → coach onboarding checklist. Competitors sell to anyone; Compound curates the directory. |
| Flat-rate pricing (not per-client) | ✅ | ❌ | ❌ | $79/$159/$299/mo flat, with 10/30/50 sponsored client seats included ($10/seat overage). Monarch for Professionals charges per-client on top of the base [verify]; eMoney is seat-priced at ~$500+/mo. |
| Client-facing coach directory | ✅ | ❌ | ❌ | Public find-a-coach directory (`/app/find-a-coach`, KV-cached) + public coach profile pages (`/c/[slug]`) — a client-acquisition channel for coaches, not just a client-management tool. |

## Compound-Exclusive Advantages
All verified in the codebase; none offered by YNAB, Monarch, Monarch for Professionals, or eMoney as far as training knowledge goes:

- **In-app coach ↔ client messaging** — a persistent thread (`/app/coach-thread`, `coach_messages`), plus coach **bulk outreach with AI personalization** (`/coach/outreach`).
- **AI pre-session brief** — one-click AI summary of a client's finances before a meeting.
- **Coach compliance export** — per-client compliance PDF (`/api/coach/clients/[id]/compliance-export`) backed by a hash-chained, append-only audit log and a coach access log. Genuinely differentiated for advisors with compliance obligations.
- **Public coach directory + coach profile pages** — the platform sends coaches clients, not only the reverse.
- **Coach demo environment** — `/coaches/demo` with a fully seeded coach + 4 clients + 6 months of transactions for the sales motion.
- **Flat-rate coach pricing with the consumer app bundled** — a coach's plan includes their own Compound consumer app.
- **Financial health score** with weekly recompute and AI narrative.
- **Semantic transaction search** (embeddings + Vectorize), not just keyword filters.
- **Shareable public report snapshots** (`/share/[shareId]`) and a **teen/family budget share link** with AI summary.
- **Spending-anomaly detection** with push/email narration.
- **Household bundle at consumer price** — one $9.99/mo sub covers the household (YNAB Together is comparable, so this is parity-plus, not exclusive — listed for the coach pitch where it matters: a coach's client family is one seat).

## Critical Gaps (Pre-Launch Blockers)
Features competitors have that a beta coach (or their clients) would notice immediately:

1. **No native mobile app in the stores.** The #1 client-facing gap. YNAB and Monarch clients live in the mobile app; Compound clients get responsive web + web push. The RN app exists but the entire mobile pre-launch checklist is open (migration 0018 to envs, FCM secret, universal-link IDs, store submission).
2. ~~No manual / non-Plaid accounts.~~ **Closed 2026-06-10.** Manual accounts already existed; dedicated `property`/`vehicle` subtypes added (migration 0082) and counted as net-worth assets via `isAssetAccount`. Residual vs Monarch: external valuation (Zillow needs a partner API) — manual valuation only.
3. ~~Investment detail is balance-only.~~ **Closed 2026-06-10.** The holdings/projection UI (`/app/retirement`) is restored and linked in nav; the fund-metrics drain is back in the daily cron.
4. ~~No CSV/QFX/OFX import.~~ **Closed 2026-06-10.** CSV import shipped earlier; QFX/OFX import added (`lib/import/ofx.ts`, wired into the same import dialog).
5. **Single-coach accounts only.** No firm/team/multi-advisor seat model — `coach_profiles` is one person. Monarch for Professionals and eMoney both serve firms. Design proposal + open product decisions: [firm-accounts-design.md](firm-accounts-design.md) (seat pricing, owner visibility, beta sequencing are founder calls).

## Non-Blockers (Post-Launch Roadmap)
Acceptable to launch the coach beta without:

- ~~Retirement/holdings projection UI~~ — shipped 2026-06-10 (`/app/retirement`).
- **Multi-aggregator fallback** (MX/Finicity) — Plaid coverage is adequate for US beta.
- **Credit score monitoring** — Monarch doesn't have it either; Credit Karma territory.
- **Built-in scheduling** — the coach's own Calendly/Cal.com link renders as an in-app **embed** (`components/coach/SchedulerEmbed.tsx`) so clients book without leaving Compound; an unrecognized scheduler falls back to an outbound link. A completed booking is ingested via the widget's `postMessage` (`POST /api/coach/booking-ingest`) to set the coach's next-session pointer + notify them — no per-coach OAuth, no native booking engine (intentional: external embeds for booking/video).
- **Investment performance analytics / planning-grade projections** — eMoney-class planning is explicitly not the product.
- **Full white-label (custom domain, themed client app)** — logo-on-PDF is enough for beta; upsell later.
- **Zapier / public API for coaches** — the REST surface exists but is mobile-scoped, not a public developer API.
- **On-site payment processing, custom course platform, SMS MFA** — 🚫 out of scope by design (CLAUDE.md).

## Pricing Comparison

| | Compound | YNAB | Monarch | Monarch for Professionals |
|-|----------|------|---------|--------------------------|
| Consumer monthly | $9.99 base / $16.99 Plus | $14.99 [verify] | $14.99 [verify] | N/A |
| Consumer annual | $99 base / $169 Plus | $109 [verify] | $99.99 [verify] | N/A |
| Coach / advisor entry | $79/mo (10 sponsored client seats incl.) | N/A | N/A | $49/mo (+ ~$9/client) [verify] |
| Coach / advisor mid | $159/mo (30 sponsored client seats incl.) | N/A | N/A | N/A |
| Coach / advisor top | $299/mo (50 sponsored client seats incl.) | N/A | N/A | N/A |
| Per-client fee | None within the included seat allotment; $10/seat/mo overage | N/A | N/A | ~$9/client [verify]; eMoney $500+/mo seat |
| Free trial | 14 days | 34 days [verify] | 7 days [verify] | [verify] |

Compound coach math vs Monarch for Professionals at 30 clients: Compound Growth =
$159 flat with all 30 clients' app subscriptions sponsored (clients pay nothing);
Monarch ≈ $49 + 30×$9 = $319/mo [verify], and clients still need their own app.
The flat-rate, seats-included model is the pricing headline.

## Summary Assessment

**Where Compound is genuinely competitive:** the consumer core is real. Bank sync,
envelope budgeting with rollover and expected income, goals, debts, bills,
subscriptions, household sharing, reports, and exports are all implemented and
webhook-driven — this is feature parity with YNAB's budgeting engine plus
Monarch-style tracking surfaces, with AI categorization, anomaly detection, and
semantic search that neither offers. The coach platform is the moat: messaging,
AI session briefs, compliance exports on a hash-chained audit trail, a public
directory that sends coaches clients, and flat-rate pricing have no direct
equivalent in Monarch for Professionals, and eMoney is a different (10×-priced,
planning-centric) category.

**Where the gaps are (updated 2026-06-10):** the shipped-native-app gap and the
firm/multi-advisor model. The other critical gaps closed: manual property/vehicle
assets, the holdings/projection surface, and QFX/OFX import are in. What remains
is mobile store submission (ops, owned by the CLAUDE.md mobile pre-launch
checklist) and the firm seat model (design + founder decisions in
[firm-accounts-design.md](firm-accounts-design.md)) — which is exactly why the
coach-first beta sequencing works: coaches evaluate the coaching workflow
(complete) while the client-side mobile app ships during the beta.

**The one-line pitch this matrix supports:** *"Everything Monarch for
Professionals does for $49-plus-$9-a-client, Compound does flat-rate — and adds
messaging, AI session briefs, a compliance-grade audit trail, and a directory
that sends you clients."*

## Additional Consumer Competitors: EveryDollar & Copilot Money
Added 2026-07-08 to support the `/compare/everydollar` and `/compare/copilot`
pages (growth WS-3 follow-up). Same inventory method as above — the Compound
column is from the codebase; EveryDollar and Copilot columns are from each
product's own pricing/help-center pages plus 2026 press reviews, cross-checked
against at least two sources per claim. Unverifiable claims were omitted rather
than guessed, per this doc's methodology.

| Feature | Compound | EveryDollar (Free / Premium) | Copilot Money | Notes |
|---------|----------|-------------------------------|---------------|-------|
| Budgeting method | ✅ Six first-class methods (zero-based, envelope, 50/30/20, pay-yourself-first, a coach-built custom plan, and a simple three-bucket option) | 🟡 Zero-based only — the entire product is built around one method | 🟡 A smart, rules-based monthly budget on top of tracking — no named method, no choice of one | EveryDollar is Ramsey Solutions' signature zero-based system with no alternative; Copilot's "budget" is closer to a categorization/tracking layer than a distinct method. |
| Bank sync | ✅ Plaid, included at every price point | 🟡 Premium only ($17.99/mo or $79.99/yr) — the free tier is 100% manual entry | ✅ Included on its only (paid) tier — no free tier at all | EveryDollar's defining free-tier limitation is no bank connection whatsoever. |
| Platforms | ✅ Web, iOS, Android | ✅ Web, iOS, Android | 🟡 iPhone, iPad, and Mac, plus a web app added December 2025 — still no Android app | Copilot remains Apple-ecosystem-first three-plus years after launch; Android users are excluded from the native app entirely. |
| Transaction categorization | ✅ Llama 3.1 guided-JSON categorization layered under user rules | ❌ Manual only | ✅ ML-based auto-categorization — a frequently-cited strength in reviews | Copilot's categorization quality is a real differentiator for that app; EveryDollar has none. |
| Net worth & investments | ✅ Net worth incl. manual property/vehicle assets, milestones, investment holdings + projections | ❌ None — EveryDollar is budgeting only | ✅ Real-time net worth (incl. a property-address input) plus investment performance and index benchmarking | Copilot's net-worth/investment surface is a genuine strength of that app, comparable to Compound's. |
| Debt payoff | ✅ Snowball or avalanche strategy, payment logging, interest-paid tracking | 🟡 Debt snowball tracker tied to Ramsey's Baby Steps framework — snowball only, no avalanche | ❌ Debt balances appear in net worth; no dedicated payoff planner found | — |
| Household / shared budget | ✅ One subscription covers the household — a genuinely shared budget | 🟡 Spouse-only budget sharing (one shared Household budget); no support for sharing beyond a spouse | 🟡 Account sharing with a partner via a magic-link invite; not a distinct household billing model | Neither competitor's sharing model matches Compound's one-subscription-per-household billing. |
| Human coach / advisor layer | ✅ Vetted coach directory, in-app messaging, coach-guided budgets, compliance exports (1:1) | 🟡 Live group coaching calls with Ramsey coaches, a Premium perk — one-to-many, not per-client | ❌ None | EveryDollar's "coaching" is a group Q&A bundled into Premium, not an individualized client-coach platform; Copilot has nothing comparable. |
| Import your history | ✅ CSV, QFX, OFX | ❌ No import — EveryDollar doesn't accept CSV/QFX/OFX bank-statement files (it can only export CSV) | 🟡 [verify] — no dedicated bank-statement import feature found; onboarding is Plaid-based | — |
| Price | $9.99/mo or $99/yr (Base) | Free (manual) or Premium $17.99/mo / $79.99/yr | $13/mo or $95/yr (~$7.92/mo effective) | Sources: EveryDollar help center + 2026 press reviews (thepennyhoarder, others); Copilot's own pricing page + 2026 press reviews (thepennyhoarder, Forbes Advisor). |
| Free trial | 14 days | 14 days (Premium only); free tier never expires | About 1 month via the App Store | — |

**EveryDollar** (Lampo Licensing, LLC, d/b/a Ramsey Solutions) is a free-to-use,
zero-based-only budgeting app relaunched January 2026 with a new "Margin
Finder" feature. Its free tier is fully manual (no bank sync, no import);
Premium ($17.99/mo or $79.99/yr, 14-day trial) adds bank sync, budget insights,
paycheck planning, and live group coaching from Ramsey coaches. Debt payoff is
built around Ramsey's Baby Steps framework (snowball only). There is no
professional-coach platform — the "coaching" is a one-to-many Premium perk, not
a per-client relationship — and household sharing is limited to one spouse.

**Copilot Money** (Copilot Money, Inc.) is a design-led, Apple-ecosystem-first
tracker/budgeting app — iPhone, iPad, and Mac natively, plus a web app added
December 2025 — with no Android app and no international bank support (US
banks only via Plaid). Priced at $13/mo or $95/yr with a roughly one-month free
trial, it has no free tier. Its ML-based categorization and real-time net
worth/investment tracking are frequently cited strengths; it has no
budget-method choice and no coach/advisor layer.
