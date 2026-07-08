# Coach Outreach Playbook — Founder-Led Sales to the First 20 Coaches

Status: PROPOSED playbook (companion to
[roadmap-5-year.md](roadmap-5-year.md) §Year 1 acquisition model). This is a
sales/marketing operating doc, not a behavioral spec. Drafted 2026-07-08.

Goal: **1–3 closed coaches/month for the first 6 months** (≈ 10–18 coaches,
which at Starter/Growth seat sponsorship translates to roughly 100–300 end
users). Each Growth coach ≈ $159/mo + up to 30 sponsored client seats — one
close is worth ~10–30 consumer signups' acquisition effort.

**Note on the trademark rule:** "Plan Ahead Method" is allowed in coach
outreach (and ONLY there — never in client-facing UI/email, per
specs/marketing-content-legal.md). Use it; it's a differentiator with coaches
who teach a method.

---

## 1. Who to target (the enumerable niche)

Independent financial coaches (not RIAs/planners — that's the Y2+ enterprise
motion). Signals of a good-fit coach: takes 1-on-1 clients, charges monthly
retainers or packages, currently duct-tapes spreadsheets + client screenshots,
active on social/podcasts about money coaching.

### Channels, in priority order

| # | Channel | Where | Why / angle |
|---|---|---|---|
| 1 | **AFCPE / AFC® holders** | afcpe.org directory, LinkedIn "AFC®" search | The certification body for financial *coaching* (vs planning). Compliance-minded — the audit-trail/compliance-export pitch lands hardest here |
| 2 | **Ramsey Preferred Coaches (RPC) + Ramsey Master Financial Coach training alumni** | Facebook groups, LinkedIn "Master Financial Coach", ramseysolutions.com coach directory | Thousands trained yearly; they teach a strict method — the budget-methods system (incl. custom method templates) is built for exactly this. Many are dissatisfied with the tooling gap after training |
| 3 | **FinCon community** | FinCon (Sept — buy a ticket, this is the one conference worth attending Y1), FinCon Facebook group, #fincon | The money-creator/coach watering hole. One good FinCon = a quarter of pipeline |
| 4 | **Coach-training program alumni** | Financial Coach Academy (Kelsa Dickey), Sagewell/other cert programs, their Facebook alumni groups | Program grads are actively shopping for their tech stack in month 1 of their practice |
| 5 | **Podcast circuit** | Financial Coaches Network podcast, Financial Coach Academy podcast, money-coach niche shows | Guest spots = authority + evergreen backlink. Pitch: "the tooling gap in financial coaching" not "my product" |
| 6 | **LinkedIn direct** | Search "financial coach" + filters (US, 2–200 followers of coach hashtags) | Highest volume, lowest hit-rate — batch it, personalize the first line |
| 7 | **Facebook/Slack groups** | "Financial Coaches Unite", Financial Coaches Network community, YNAB-coach adjacent groups | Give-first posting (see §4); DMs only after visible participation |
| 8 | **Existing directory coaches' peers** | Ask every closed coach: "who are 2 coaches you respect?" | Warm referrals close 3–5× colder channels; make the ask part of onboarding |

### Weekly operating cadence (fits the ~40–50% founder distribution load)

- **20 personalized first-touches/week** (LinkedIn + email mix)
- **Follow-up sequence:** day 3, day 10, day 25 (3 touches then park; ~80% of
  replies come from follow-ups, not the first touch)
- **2 demo calls/week booked** target (10% touch→call is normal for a warm
  niche with a good first line)
- **1 community post or podcast pitch/week**
- Track in a simple sheet (or `/admin` later): name, channel, touch dates,
  stage (touched → replied → demo → trial → closed → lost+reason)

Expected math: 20 touches/wk → ~2 calls/wk → ~1 close per 3–4 calls ≈ **2–3
coaches/month**. If calls close worse than 1-in-5, the pitch is wrong; if
touches book worse than 5%, the targeting is wrong. Fix the failing stage,
not everything.

---

## 2. The pitch (grounded in competitive-matrix.md)

**One-liner:** *"Everything Monarch for Professionals does for $49-plus-$9-a-
client, Compound does flat-rate — and adds messaging, AI session briefs, a
compliance-grade audit trail, and a directory that sends you clients."*

Lead with the coach's economics, not features:

1. **Flat-rate, clients included.** Growth = $159/mo with 30 sponsored client
   seats — the clients pay nothing. Monarch ≈ $49 + $9/client = $319/mo at 30
   clients, *and* clients still buy their own app. The coach's cost per
   client: ~$5 vs ~$11 — and "your clients get the app free from you" is a
   coach's marketing line, not just savings.
2. **You see what your clients actually do** — real transactions, budgets,
   goals, debts, read-only, with every access logged. No more screenshot
   archaeology before sessions.
3. **AI pre-session brief** — one click before each meeting: what changed,
   what's off-track, what to talk about.
4. **Your method, in the product.** Three-bucket / zero-based / 50-30-20 /
   fully custom templates — the client's daily app enforces what the coach
   teaches (this is the Ramsey-alumni hook).
5. **Compliance without trying** — hash-chained audit log, coach access log,
   per-client compliance PDF export (the AFCPE hook).
6. **The directory sends YOU clients** — public `/coaches` profile at no
   extra cost (flywheel: every coach who joins strengthens this claim).

**Demo:** `/coaches/demo` is the whole sales deck — seeded coach, 4 clients,
6 months of data. Send it BEFORE the call ("poke around as a real coach"),
drive it live ON the call, end on the client-side view ("this is what your
client sees every day").

### Objection handling

| Objection | Answer |
|---|---|
| "No mobile app?" | In App Store review now (WS-13) — give the honest date; offer to notify at approval. This objection dies on its own within weeks; until then, responsive web + web push |
| "My clients are on YNAB already" | CSV/OFX/QFX import brings history in; `/compare/ynab` does the arguing; sponsored seat means switching costs the client $0 |
| "I already use spreadsheets" | Don't fight it — "keep them; what you're missing is seeing the data without asking for it, and the audit trail when a client disputes something" |
| "Is my clients' bank data safe?" | Plaid (read-only, no credentials stored), encryption at rest, ISO 27001 ISMS + SOC 2 readiness docs exist — offer the security page |
| "What if I leave?" | Client keeps their data + export; no lock-in contract, monthly billing |
| "Price?" | Anchor against Monarch-for-Pros math above; 10-client Starter at $79 = $7.90/client all-in |

---

## 3. Onboarding a closed coach (make the first 10 reference customers)

The first ~10 coaches are design partners, not just revenue:

- White-glove setup call: profile, method/template config, first client
  invites sent live on the call.
- Weekly check-in for the first month; log every friction point (feeds the
  Y1 "attribution-driven funnel fixes" budget).
- At day 30, ask for three things: a testimonial (WS-11 pipeline), 2 peer
  referrals (§1 channel 8), and permission to feature them in the directory
  launch email.
- Watch `coach_access_log` + roster activity for engagement — a coach whose
  clients aren't connecting banks in week 1 is churning in month 2; intervene
  early.

---

## 4. Community give-first rules (channels 3, 5, 7)

Never open with the product. The content that earns the right to mention it:

- "How I'd structure a client-data workflow without screenshots" (leads to
  the coach view organically)
- The Mint-shutdown / YNAB-price-hike migration guides (the `/compare/*`
  content, reposted natively per community norms)
- Coach-economics breakdowns (the $/client math from §2 as a vendor-neutral
  comparison table — include competitors honestly; the honesty *is* the pitch)
- Answer questions for free, plug nothing, keep the profile link doing the work.

Attribution: every link shared carries `utm_source=<community>` so WS-1 shows
which channels actually convert — kill the ones that don't by month 3.

---

## 5. What NOT to do in months 1–6

- **No paid ads** until the funnel has organic conversion data (WS-1) —
  buying traffic into an unmeasured funnel burns cash to learn nothing.
- **No RIA/enterprise pursuit** — they'll ask for SSO, SOC 2 Type II, and
  procurement cycles (that's the Y2–Y4 motion; park them politely and keep
  the list warm).
- **No affiliate/rev-share promises** — explicitly deferred (growth-plan D3)
  until attribution proves the channel; don't let a prospect negotiate it
  into existence early.
- **No custom-feature commitments to close a deal** — route asks into the
  missing_feature/admin pipeline; design partners get *influence*, not a
  roadmap veto.

## 6. Review cadence

Every 2 weeks: touches / replies / calls / closes vs the §1 math, plus
lost-reasons. Monthly: kill or double each channel by observed cost-per-close
(founder-hours count as cost). At coach #10: pause, write down what the
repeatable pitch actually turned out to be, and decide whether the Y1 target
(15–20) needs re-planning up or down.
