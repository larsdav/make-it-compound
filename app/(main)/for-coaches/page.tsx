import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import SectionHeading from "@/components/ui/SectionHeading";
import { COACH_TIERS, PRICE_MONTHLY_USD } from "@/app/(main)/_home/pricing-constants";
import { COACH_SEAT_OVERAGE_USD } from "@/lib/coach/plans";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Financial Coaching Software",
  description:
    "Financial coaching software with live client budget and transaction data, so you walk into every session already knowing exactly where they stand.",
  alternates: { canonical: "/for-coaches" },
  openGraph: {
    title: "Compound for Coaches",
    description: "Run your practice on live client data, not self-reports.",
    url: `${SITE_URL}/for-coaches`,
    siteName: "Make It Compound",
    type: "website",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const FAQ = [
  {
    q: "Who can apply?",
    a: "Any financial coach, advisor, or planner — no certification required. Tell us about your practice, agree to the Coach Agreement, and we'll review your application within 2 business days.",
  },
  {
    q: "What does the application involve?",
    a: "A short form about your practice and a review of our Coach Agreement. We approve every application manually — you'll hear back within 2 business days. No pitch calls required.",
  },
  {
    q: "What do my clients see vs. what I see?",
    a: "Your clients see the full Compound app — budget, transactions, goals, accounts. You see the same data, read-only. They never see your session notes.",
  },
  {
    q: "Can clients remove my access?",
    a: "Yes, any time — from their settings page. Every coach connection is visible in their transparency log so trust stays mutual.",
  },
  {
    q: "How does client billing work?",
    a: `Your plan includes sponsored seats (10 on Starter, 30 on Growth, 50 on Pro). Sponsored clients never see a bill. Extra seats are $${COACH_SEAT_OVERAGE_USD}/mo each, or clients can subscribe themselves at $${PRICE_MONTHLY_USD}/mo.`,
  },
  {
    q: "What happens if I cancel?",
    a: "Your clients keep their data and accounts. Clients on a sponsored seat get a 14-day grace period to start their own subscription. You lose dashboard access until you resubscribe.",
  },
];

export default function ForCoachesPage() {
  return (
    <main className="text-brand-black">

      {/* ── Hero ──────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream overflow-hidden relative">
        {/* Subtle ambient decoration */}
        <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
          <div className="absolute top-0 right-0 w-[600px] h-[600px] bg-mint/5 rounded-full blur-3xl translate-x-1/2 -translate-y-1/4" />
        </div>

        <div className="relative max-w-6xl mx-auto px-6 lg:px-10 pt-20 lg:pt-28 pb-0">
          <div className="max-w-3xl">
            <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-5">
              Compound for Coaches
            </p>
            <h1 className="text-4xl lg:text-[3.5rem] font-bold leading-[1.08] tracking-tight text-brand-black">
              Walk into every session<br />
              <span className="text-brand-green">already knowing</span><br />
              where they stand.
            </h1>
            <p className="mt-7 text-lg text-gray-600 max-w-xl leading-relaxed">
              Stop spending the first 10 minutes catching up. Compound is financial coaching
              software that gives you live budget and transaction data for every client — and
              lets you run your own methodology inside their app.
            </p>
            <div className="mt-10 flex flex-col sm:flex-row gap-3">
              <Link
                href="/coaches/apply"
                className="px-8 py-4 rounded-xl bg-brand-green text-white font-bold text-sm hover:bg-brand-green/85 transition-colors text-center"
              >
                Apply as a Coach
              </Link>
              <Link
                href="/coaches/demo"
                className="px-8 py-4 rounded-xl border-2 border-brand-black/10 bg-white font-bold text-sm hover:bg-stone-50 transition-colors text-center"
              >
                See a live client demo →
              </Link>
            </div>
            <p className="mt-4 text-xs text-gray-400">
              34-day free trial once approved · card required, no charge until it ends
            </p>
          </div>

          {/* AI Session Brief mockup — light card */}
          <div className="mt-16 lg:mt-20">
            <div className="w-full max-w-2xl bg-white rounded-t-2xl border border-stone-200 shadow-xl overflow-hidden">
              {/* Window chrome */}
              <div className="px-5 py-3 bg-stone-50 border-b border-stone-100 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="w-2 h-2 rounded-full bg-mint" />
                  <span className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                    AI Session Brief
                  </span>
                </div>
                <span className="text-xs text-gray-400 font-mono">Sarah M. · Today 2:00 PM</span>
              </div>
              <div className="p-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-gold/10 rounded-xl p-4 border border-gold/15">
                  <div className="text-xs text-gold-deep font-semibold uppercase tracking-wider mb-2.5">
                    Since last session
                  </div>
                  <div className="text-brand-black text-sm space-y-1.5 leading-snug">
                    <div>Budget adherence{" "}
                      <span className="text-brand-green font-semibold">↑ 12%</span>
                    </div>
                    <div className="text-gray-700">3 goals progressed</div>
                    <div className="text-danger text-xs">2 transactions flagged</div>
                  </div>
                </div>
                <div className="bg-brand-green/5 rounded-xl p-4 sm:col-span-2 border border-brand-green/10">
                  <div className="text-xs text-brand-green font-semibold uppercase tracking-wider mb-2.5">
                    Suggested talking points
                  </div>
                  <ul className="space-y-2 text-sm text-gray-700">
                    <li className="flex gap-2">
                      <span className="text-gold-deep shrink-0">•</span>
                      Amazon: $340 this month vs $180 target
                    </li>
                    <li className="flex gap-2">
                      <span className="text-brand-green shrink-0">•</span>
                      Emergency fund hit 3-month milestone
                    </li>
                    <li className="flex gap-2">
                      <span className="text-gray-400 shrink-0">•</span>
                      Car payment detected, unbudgeted
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── The Problem ───────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <div className="mb-12">
            <SectionHeading
              eyebrow="The problem"
              title="The session shouldn't start with a debrief."
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[
              {
                n: "01",
                title: "The catch-up problem",
                body: "You spend the first 10 minutes of every session asking what happened since you last spoke. Your clients summarize from memory. It's always incomplete.",
              },
              {
                n: "02",
                title: "The self-report problem",
                body: "Clients tell you they stuck to the budget. Or that it was \"a bad month\". You have no way to verify, challenge, or dig deeper.",
              },
              {
                n: "03",
                title: "The method problem",
                body: "Your methodology — the framework you've spent years refining — gets reduced to a PDF they half-read and a spreadsheet they abandon.",
              },
            ].map((item) => (
              <div key={item.n} className="relative bg-stone-50 rounded-2xl p-7 overflow-hidden">
                <div className="text-6xl font-black text-stone-100 absolute top-4 right-5 select-none leading-none">
                  {item.n}
                </div>
                <Heading level={3} as="h3" className="mb-2 relative">{item.title}</Heading>
                <p className="text-sm text-gray-600 leading-relaxed relative">{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Methodology Differentiator ────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-16 items-center">
            <div>
              <SectionHeading
                align="left"
                eyebrow="The differentiator"
                title="Your methodology. Inside their app."
                subtitle="No other tool lets you assign your own budgeting framework to a client's real financial data. Compound supports six built-in methods — and lets you build a fully custom framework with your own bucket names, descriptions, and color palette."
              />
              <p className="text-gray-700 leading-relaxed mt-4 mb-7">
                When a client works inside Compound, they&apos;re working inside your system — not a
                generic app they&apos;ll abandon in two weeks.
              </p>
              <div className="flex flex-wrap gap-2">
                {[
                  "Pay Yourself First",
                  "Envelope",
                  "Zero-Based",
                  "50/30/20",
                  "Plan Ahead",
                  "Custom Framework",
                ].map((m) => (
                  <span
                    key={m}
                    className={`text-xs font-semibold px-3 py-1.5 rounded-full ${
                      m === "Custom Framework"
                        ? "bg-brand-green text-white"
                        : "bg-white border border-stone-200 text-gray-700"
                    }`}
                  >
                    {m}
                  </span>
                ))}
              </div>
            </div>

            {/* Generic vs. Custom card comparison */}
            <div className="space-y-3">
              {/* Before — generic */}
              <div className="bg-stone-100 rounded-2xl p-5 border border-stone-200 opacity-50">
                <div className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">
                  Generic app
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {["Housing", "Food", "Transport", "Entertainment", "Savings", "Other"].map((b) => (
                    <div key={b} className="bg-white rounded-lg p-2.5 text-center">
                      <div className="text-xs text-gray-500">{b}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* After — your framework */}
              <div className="bg-white rounded-2xl p-5 border-2 border-brand-green relative shadow-sm">
                <div className="absolute -top-2.5 left-5">
                  <span className="bg-gradient-gold text-ink text-xs font-bold px-3 py-1 rounded-full">
                    Your Framework
                  </span>
                </div>
                <div className="text-xs font-semibold text-brand-green uppercase tracking-wider mb-3 mt-1">
                  The Freedom Method™
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { name: "Foundation",    cls: "bg-mint/15 text-evergreen" },
                    { name: "Freedom Fund",  cls: "bg-gold/15 text-gold-deep" },
                    { name: "Future Self",   cls: "bg-brand-green/10 text-brand-green" },
                    { name: "Life Fuel",     cls: "bg-sage/15 text-brand-black" },
                    { name: "Peace Fund",    cls: "bg-stone-100 text-gray-700" },
                    { name: "Give",          cls: "bg-stone-50 text-gray-500" },
                  ].map((b) => (
                    <div key={b.name} className={`${b.cls} rounded-lg p-2.5 text-center`}>
                      <div className="text-xs font-medium leading-snug">{b.name}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Workflow Features ──────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Everything you get"
              title="Built for the coaching workflow"
            />
          </div>
          <div className="space-y-12">
            {[
              {
                phase: "Before the session",
                pillCls: "bg-gold/10 text-gold-deep",
                features: [
                  {
                    title: "AI Session Brief",
                    body: "A one-page summary of what changed since your last call — budget shifts, goal progress, flagged transactions — generated automatically before every appointment.",
                  },
                  {
                    title: "Book-of-Business Dashboard",
                    body: "Every client at a glance. Net worth, budget health score, savings rate, last activity, and who needs attention before you open your calendar.",
                  },
                  {
                    title: "Meeting Cadence Alerts",
                    body: "Set a check-in rhythm per client. See who's overdue and reach out before they drift.",
                  },
                ],
              },
              {
                phase: "During the session",
                pillCls: "bg-brand-green/10 text-brand-green",
                features: [
                  {
                    title: "Live Transaction Data",
                    body: "Real bank data via Plaid, categorized and refreshed throughout the day. Stop making decisions based on memory.",
                  },
                  {
                    title: "Budget vs. Actual View",
                    body: "See exactly where they overspent, underspent, and where the plan is holding. Turn opinions into observations.",
                  },
                  {
                    title: "Encrypted Session Notes",
                    body: "Private notes attached to each client, encrypted at rest. Your clients never see them — a hard privacy boundary you can promise.",
                  },
                ],
              },
              {
                phase: "Between sessions",
                pillCls: "bg-mint/15 text-evergreen",
                features: [
                  {
                    title: "Action Items & Goal Proposals",
                    body: "Assign follow-ups your client accepts in one tap. Coaching that continues between sessions, not just during them.",
                  },
                  {
                    title: "Client Messaging",
                    body: "A private thread right next to their numbers. No more chasing context over email.",
                  },
                  {
                    title: "Compliance-Ready Exports",
                    body: "One-click PDF of a client snapshot or session-notes history — for your records or a compliance file.",
                  },
                ],
              },
            ].map((phase) => (
              <div
                key={phase.phase}
                className="grid grid-cols-1 lg:grid-cols-4 gap-5 items-start"
              >
                <div className="lg:pt-1">
                  <span
                    className={`inline-block px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider ${phase.pillCls}`}
                  >
                    {phase.phase}
                  </span>
                </div>
                <div className="lg:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {phase.features.map((f) => (
                    <div key={f.title} className="bg-stone-50 rounded-2xl p-5">
                      <Heading level={4} as="h3" className="mb-2">{f.title}</Heading>
                      <p className="text-xs text-gray-500 leading-relaxed">{f.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Secondary feature chips */}
          <div className="mt-14 pt-12 border-t border-stone-100">
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-6 text-center">
              Also included
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { title: "Bulk Client Outreach",      body: "Message a whole cohort at once, AI-personalized per client." },
                { title: "Public Coach Profile",      body: "A directory card and shareable link for prospective clients." },
                { title: "Roster Insights",           body: "Aggregate net worth, savings rate, and budget health across your whole practice." },
                { title: "Sponsored Client Seats",    body: "Client subscriptions covered by your plan — they never see a bill." },
              ].map((f) => (
                <div key={f.title} className="bg-stone-50 rounded-xl p-4">
                  <Heading level={4} as="h3" className="mb-1.5">{f.title}</Heading>
                  <p className="text-xs text-gray-500 leading-relaxed">{f.body}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ── The Math ──────────────────────────────────────────────────────── */}
      <section className="bg-stone-50">
        <div className="max-w-4xl mx-auto px-6 lg:px-10 py-20">
          <div className="mb-12">
            <SectionHeading
              eyebrow="The math"
              title="What your practice looks like at 30 clients"
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
            {[
              {
                stat: "5 hrs",
                label: "Saved per month",
                color: "text-brand-green",
                body: "Avg 10-min catch-up removed from 30 sessions — time reclaimed for actual coaching.",
              },
              {
                stat: "3×",
                label: "Richer sessions",
                color: "text-gold-deep",
                body: "Start every call from live data, not your client's version of events.",
              },
              {
                stat: "$159",
                label: "For your whole practice",
                color: "text-mint",
                body: "Growth plan covers 30 clients + their sponsored seats. Less than one session fee.",
              },
            ].map((item) => (
              <div
                key={item.stat}
                className="bg-white rounded-2xl p-6 border border-stone-200 shadow-sm"
              >
                <div className={`text-4xl font-black mb-1 ${item.color}`}>{item.stat}</div>
                <div className="text-sm font-semibold text-brand-black mb-2">{item.label}</div>
                <div className="text-xs text-gray-500 leading-relaxed">{item.body}</div>
              </div>
            ))}
          </div>
          <p className="text-center text-xs text-gray-400 max-w-lg mx-auto">
            Time figures based on eliminating a 10-minute catch-up from 30 monthly sessions.
            Your actual session rhythm may vary.
          </p>
        </div>
      </section>

      {/* ── Trust ─────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-16">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white rounded-2xl p-8 border border-stone-100">
              <Heading level={3} as="h3" className="mb-3">Your clients never see a bill.</Heading>
              <p className="text-sm text-gray-600 leading-relaxed mb-4">
                Your plan includes sponsored seats — your clients&apos; Compound subscriptions are
                covered. They connect their accounts, work inside your framework, and never hit a
                paywall.
              </p>
              <p className="text-xs text-gray-400">
                Extra seats beyond your allotment are ${COACH_SEAT_OVERAGE_USD}/mo each, or clients
                can subscribe themselves at ${PRICE_MONTHLY_USD}/mo.
              </p>
            </div>
            <div className="bg-white rounded-2xl p-8 border border-stone-100">
              <Heading level={3} as="h3" className="mb-3">Read-only. Always.</Heading>
              <p className="text-sm text-gray-600 leading-relaxed mb-4">
                You can never move money or change a client&apos;s data. Bank tokens are encrypted with
                AES-256-GCM. Clients can disconnect you any time from their settings — every coach
                connection is visible in their transparency log.
              </p>
              <Link
                href="/security"
                className="text-xs text-brand-green font-semibold underline underline-offset-4 hover:text-brand-green/75"
              >
                See the full security architecture + DPA →
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── Pricing ───────────────────────────────────────────────────────── */}
      <section id="pricing" className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <div className="mb-3">
            <SectionHeading
              eyebrow="Pricing"
              title="Coach plans"
              subtitle="34-day free trial once approved · cancel any time · unlimited sessions and notes"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mt-12">
            {COACH_TIERS.map((tier) => (
              <div
                key={tier.name}
                className={`relative rounded-2xl p-8 flex flex-col ${
                  tier.featured
                    ? "border-2 border-brand-green bg-brand-green/5"
                    : "border border-stone-200 bg-stone-50"
                }`}
              >
                {tier.featured && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                    <span className="bg-gradient-gold text-ink text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap">
                      Most popular
                    </span>
                  </div>
                )}
                <div
                  className={`text-xs font-bold uppercase tracking-widest mb-2 ${
                    tier.featured ? "text-brand-green" : "text-gray-500"
                  }`}
                >
                  {tier.name}
                </div>
                <div className="text-4xl font-black mb-1 text-brand-black">
                  ${tier.priceUsd}
                  <span className="text-base font-normal text-gray-400">/mo</span>
                </div>
                <div className="text-sm text-gray-500 mb-1">{tier.cap}</div>
                <div
                  className={`text-sm font-semibold mb-1 ${
                    tier.featured ? "text-brand-green" : "text-brand-green"
                  }`}
                >
                  {tier.includedSponsoredSeats} sponsored seats included
                </div>
                <div className="text-xs text-gray-400 mb-6">
                  +${COACH_SEAT_OVERAGE_USD}/mo per extra seat
                </div>
                <div className="text-xs text-gray-500 leading-relaxed flex-1">
                  {tier.description}
                </div>
                <div className="mt-8">
                  <Link
                    href="/coaches/apply"
                    className={`block text-center text-sm font-bold py-3 px-6 rounded-xl transition-colors ${
                      tier.featured
                        ? "bg-brand-green text-white hover:bg-brand-green/85"
                        : "border-2 border-brand-black/10 text-brand-black hover:bg-stone-100"
                    }`}
                  >
                    Apply for {tier.name}
                  </Link>
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-400 text-center mt-8 max-w-xl mx-auto">
            Your plan includes your own Compound app — you&apos;re never double-charged for using the
            product yourself.
          </p>
        </div>
      </section>

      {/* ── FAQ ───────────────────────────────────────────────────────────── */}
      <section className="bg-stone-50">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-20">
          <div className="mb-10">
            <SectionHeading eyebrow="Questions" title="Common questions" />
          </div>
          <div className="space-y-4">
            {FAQ.map((item) => (
              <details key={item.q} className="bg-white rounded-2xl p-6 group border border-stone-100">
                <summary className="font-bold cursor-pointer list-none flex items-center justify-between text-sm">
                  {item.q}
                  <span className="text-brand-green text-xl group-open:rotate-45 transition-transform duration-200 shrink-0 ml-4">
                    +
                  </span>
                </summary>
                <p className="mt-4 text-sm text-gray-600 leading-relaxed">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Final CTA ─────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-24 text-center">
          <div className="h-1 w-16 bg-gradient-gold rounded-full mx-auto mb-8" />
          <Heading level={1} as="h2" className="mb-6">
            Your best sessions are the ones<br />
            where you already know the answer.
          </Heading>
          <p className="text-gray-600 mb-10 leading-relaxed max-w-xl mx-auto">
            Apply in two minutes. Review within 2 business days. Your 34-day free trial starts
            the day you&apos;re approved — no charge until it ends.
          </p>
          <Link
            href="/coaches/apply"
            className="inline-block px-10 py-5 rounded-xl bg-brand-green text-white font-bold text-base hover:bg-brand-green/85 transition-colors"
          >
            Apply as a Coach
          </Link>
          <p className="mt-5 text-xs text-gray-400">
            card required · no charge for 34 days · cancel any time
          </p>
          <div className="mt-10 pt-10 border-t border-stone-100">
            <p className="text-sm text-gray-500 mb-3">Want to see a client dashboard first?</p>
            <Link
              href="/coaches/demo"
              className="text-sm text-brand-green font-semibold underline underline-offset-4 hover:text-brand-green/75"
            >
              Take a 2-minute tour →
            </Link>
          </div>
        </div>
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: FAQ.map((item) => ({
            "@type": "Question",
            name: item.q,
            acceptedAnswer: { "@type": "Answer", text: item.a },
          })),
        }}
      />
    </main>
  );
}
