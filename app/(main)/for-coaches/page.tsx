import type { Metadata } from "next";
import Link from "next/link";
import { COACH_TIERS, PRICE_MONTHLY_USD } from "@/app/(main)/_home/pricing-constants";
import { COACH_SEAT_OVERAGE_USD } from "@/lib/coach/plans";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Compound for Coaches — your clients' real numbers, right in your corner",
  description: "Compound for Coaches gives financial coaches a live, read-only view of every client's budget and transactions. Built by a financial coach for financial coaches.",
  alternates: { canonical: "/for-coaches" },
  openGraph: {
    title: "Compound for Coaches",
    description: "Walk into every coaching session already knowing where your client stands.",
    url: "/for-coaches",
    type: "website",
  },
};

export default function ForCoachesPage() {
  return (
    <main className="text-brand-black">
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20 lg:py-28 text-center">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Compound for Coaches</p>
          <h1 className="text-4xl lg:text-6xl font-bold leading-tight">
            Your Clients&apos; Real Numbers.<br />
            <span className="text-brand-green">Right in Your Corner.</span>
          </h1>
          <p className="mt-6 text-lg lg:text-xl text-gray-700 max-w-2xl mx-auto leading-relaxed">
            Compound for Coaches gives you a read-only view of every client&apos;s budget and transactions, updated throughout the day — so every
            session starts with facts, not guesses.
          </p>
          <div className="mt-10 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/coaches/apply"
              className="px-8 py-4 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85"
            >
              Apply Now
            </Link>
            <Link
              href="#pricing"
              className="px-8 py-4 rounded-xl border-2 border-brand-black/10 bg-white font-bold text-sm hover:bg-stone-50"
            >
              See Pricing
            </Link>
          </div>
          <p className="mt-4 text-xs text-gray-500">We review every application · 34 days free once approved · card required, no charge until it ends</p>
          <p className="mt-6 text-sm">
            <Link href="/coaches/demo" className="text-brand-green font-semibold underline underline-offset-4 hover:text-brand-green/80">
              Or take a 2-minute tour of a sample client dashboard — no signup →
            </Link>
          </p>
        </div>
      </section>

      {/* ── Problem ──────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <Heading level={1} as="h2" className="text-center mb-10">Sound Familiar?</Heading>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              "Clients tell you they're budgeting but can't show you the numbers.",
              "Sessions start with 10 minutes of catching up on what happened since last time.",
              "You give great advice but have no way to see if it's being followed.",
              "Spreadsheets get shared once then go stale.",
            ].map((problem) => (
              <li key={problem} className="bg-stone-50 rounded-2xl p-6 text-gray-700 leading-relaxed">
                {problem}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <Heading level={1} as="h2" className="text-center mb-12">How Compound Works for Coaches</Heading>
          <ol className="grid grid-cols-1 md:grid-cols-4 gap-6">
            {[
              { n: 1, title: "Apply in Two Minutes",        body: "Tell us about your practice and agree to the Coach Agreement. Every application is reviewed before we grant access to client financial data — you’ll hear back within 2 business days." },
              { n: 2, title: "Invite Your Clients",          body: "Send an email — they set up their Compound account in minutes. Sponsor their seat (included in your plan) and they never see a bill." },
              { n: 3, title: "See Every Client's Live Data", body: "Budgets, accounts, transactions — read-only, updated in real time." },
              { n: 4, title: "Walk into Every Session Ready", body: "Start every conversation already knowing where they stand." },
            ].map((step) => (
              <li key={step.n} className="bg-white rounded-2xl p-6">
                <div className="w-10 h-10 rounded-full bg-brand-green dark:bg-pine-deep text-white flex items-center justify-center font-bold mb-4">
                  {step.n}
                </div>
                <h3 className="font-bold text-lg mb-2">{step.title}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── Features ─────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <Heading level={1} as="h2" className="text-center mb-12">What You Get</Heading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              { title: "Live Client Dashboard",          body: "Every client at a glance — connection status, budget health, savings rate, and last activity. Filter to who needs attention." },
              { title: "Real Transaction Data",          body: "Not self-reported estimates. Actual bank transactions, categorized and updated throughout the day via Plaid." },
              { title: "Book-of-Business Insights",      body: "Combined net worth, aggregate savings rate, budget-health histogram, and top merchants across your whole roster." },
              { title: "Encrypted Session Notes",        body: "Private notes attached to each client. Encrypted at rest. Clients never see them — a hard privacy boundary." },
              { title: "Action Items & Goal Proposals",  body: "Assign follow-ups and propose savings goals your client can accept in one tap. Coaching that continues between sessions." },
              { title: "Two-Way Client Messaging",       body: "A private thread with each client, right next to their numbers. No more chasing context over email." },
              { title: "Sponsored Client Seats",         body: "Your plan covers your clients' Compound subscriptions — 10 to 50 seats included depending on your tier. Clients never see a bill." },
              { title: "Your Methodology, Their App",    body: "Assign each client a budgeting method — envelope, zero-based, 50/30/20, pay-yourself-first, and more — or build a fully custom framework with your own buckets and language." },
              { title: "AI Session Brief",               body: "A one-glance summary of what changed since last session, generated automatically before every call." },
              { title: "Meeting Cadence Tracking",       body: "Set a rhythm per client and see at a glance who's overdue for their next check-in." },
              { title: "Compliance-Ready Exports",       body: "One-click PDF of a client's snapshot or your session-notes history — for your records or a compliance file." },
              { title: "Bulk Client Outreach",           body: "Message a whole cohort (inactive, over budget, new) at once, AI-personalized per recipient." },
              { title: "Your Own Public Coach Profile",  body: "A directory card and shareable link so prospective clients can find you and book an intro call." },
              { title: "Read-Only on Their Money",       body: "You can never move money or change a client's data. They keep full control and can disconnect any time." },
            ].map((f) => (
              <div key={f.title} className="bg-stone-50 rounded-2xl p-6">
                <h3 className="font-bold text-lg mb-2 text-brand-green">{f.title}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Trust ────────────────────────────────────────────────────────── */}
      <section className="bg-gradient-deep-evergreen text-paper">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-16 text-center">
          <h2 className="text-2xl lg:text-3xl font-bold mb-4">Built for the Way Coaches Actually Work.</h2>
          <p className="text-base lg:text-lg leading-relaxed opacity-90">
            Compound exists because the tool every financial coach wanted didn&apos;t exist yet — live client data, encrypted session notes, and a real budgeting app the client actually uses.
          </p>
          <p className="mt-6 text-sm">
            <Link href="/security" className="text-gold-light font-semibold underline underline-offset-4 hover:text-gold">
              See how we protect client data + read the DPA →
            </Link>
          </p>
        </div>
      </section>

      {/* ── Pricing ──────────────────────────────────────────────────────── */}
      <section id="pricing" className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <Heading level={1} as="h2" className="text-center mb-2">Coach Plans</Heading>
          <p className="text-sm text-gray-500 text-center mb-12">34-day free trial once approved · cancel any time · all plans include unlimited sessions and notes</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {COACH_TIERS.map((tier) => (
              <div
                key={tier.name}
                className={`rounded-2xl p-8 border-2 ${tier.featured ? "border-brand-green bg-brand-green-light" : "border-stone-200 bg-white"}`}
              >
                {tier.featured && (
                  <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-2">Most popular</p>
                )}
                <Heading level={3} className="mb-2">{tier.name}</Heading>
                <p className="text-3xl font-bold text-brand-black mb-1">${tier.priceUsd}<span className="text-base font-normal text-gray-500">/mo</span></p>
                <p className="text-sm text-gray-600 mb-1">{tier.cap}</p>
                <p className="text-sm font-semibold text-brand-green mb-1">{tier.includedSponsoredSeats} sponsored client seats included</p>
                <p className="text-xs text-gray-400 mb-6">+${COACH_SEAT_OVERAGE_USD}/mo per extra seat</p>
                <p className="text-xs text-gray-500 leading-relaxed">{tier.description}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500 text-center mt-10 max-w-xl mx-auto">
            Your coach plan includes your own Compound app, plus sponsored client seats that cover your clients&apos; subscriptions — they never see a bill. Extra seats beyond your allotment are ${COACH_SEAT_OVERAGE_USD}/month each, or clients can subscribe themselves at ${PRICE_MONTHLY_USD}/month.
          </p>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-20">
          <Heading level={1} as="h2" className="text-center mb-10">Common Questions</Heading>
          <div className="space-y-5">
            {[
              { q: "What do my clients see vs. what I see?",
                a: "Your clients see the full Compound app — budget, transactions, goals, accounts. You see the same data, read-only. They never see your session notes." },
              { q: "Can my clients remove my access?",
                a: "Yes, anytime — from their settings page. We surface every coach access in their transparency log so trust stays mutual." },
              { q: "Is client financial data secure?",
                a: "Yes. Bank tokens are encrypted with AES-256-GCM. RLS policies enforce that only the customer, their connected coach, and platform admin can read their rows." },
              { q: "How does client billing work?",
                a: `Your plan includes sponsored client seats — 10 on Starter, 30 on Growth, 50 on Pro. Sponsoring a client covers their Compound subscription, so they never see a bill. Extra seats beyond your allotment are $${COACH_SEAT_OVERAGE_USD}/month each, or a client can subscribe on their own at $${PRICE_MONTHLY_USD}/month. Your own Compound app is always included — you're never double-charged for using the product yourself.` },
              { q: "What happens to my clients if I cancel?",
                a: "Their data is untouched. They keep their Compound account, and clients on a sponsored seat get a 14-day grace period to start their own subscription. The coach connection stays in our records but you lose dashboard access until you resubscribe." },
              { q: "Who can sign up?",
                a: "Any financial coach, advisor, or planner — no certification required. Tell us about your practice, agree to the Coach Agreement, and we'll review your application within 2 business days. You add your bio, photo, specialties, and booking link from your coach settings once you're approved." },
            ].map((item) => (
              <details key={item.q} className="bg-white rounded-2xl p-6 group">
                <summary className="font-bold cursor-pointer list-none flex items-center justify-between">
                  {item.q}
                  <span className="text-brand-green text-xl group-open:rotate-45 transition-transform">+</span>
                </summary>
                <p className="mt-4 text-sm text-gray-600 leading-relaxed">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Final CTA ────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-20 text-center">
          <Heading level={1} as="h2" className="mb-6">Ready to Upgrade Your Coaching Practice?</Heading>
          <Link
            href="/coaches/apply"
            className="inline-block px-10 py-5 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-base hover:bg-brand-green/85"
          >
            Apply to Join
          </Link>
          <p className="mt-4 text-xs text-gray-500">We review every application within 2 business days · 34 days free once approved · card required, no charge until it ends</p>
        </div>
      </section>
    </main>
  );
}
