import type { Metadata } from "next";
import Link from "next/link";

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

interface PlanTier {
  name:        string;
  priceUsd:    number;
  cap:         string;
  description: string;
  featured?:   boolean;
}

const PLAN_TIERS: PlanTier[] = [
  { name: "Starter", priceUsd: 49,  cap: "up to 10 clients",  description: "Solo practitioners getting started." },
  { name: "Growth",  priceUsd: 99,  cap: "up to 30 clients",  description: "A growing book of business.", featured: true },
  { name: "Pro",     priceUsd: 199, cap: "unlimited clients", description: "Full practice with a team or large roster." },
];

export default function ForCoachesPage() {
  return (
    <main className="text-brand-black">
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20 lg:py-28 text-center">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Compound for Coaches</p>
          <h1 className="text-4xl lg:text-6xl font-bold leading-tight">
            Your clients&apos; real numbers.<br />
            <span className="text-brand-green">Right in your corner.</span>
          </h1>
          <p className="mt-6 text-lg lg:text-xl text-slate-700 max-w-2xl mx-auto leading-relaxed">
            Compound for Coaches gives you a live view of every client&apos;s budget and transactions — so every
            session starts with facts, not guesses.
          </p>
          <div className="mt-10 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/coaches/apply"
              className="px-8 py-4 rounded-xl bg-brand-green text-white font-bold text-sm hover:bg-brand-green/85"
            >
              Start Free Trial
            </Link>
            <Link
              href="#pricing"
              className="px-8 py-4 rounded-xl border-2 border-brand-black/10 bg-white font-bold text-sm hover:bg-stone-50"
            >
              See Pricing
            </Link>
          </div>
          <p className="mt-4 text-xs text-slate-500">7-day free trial · no credit card required · cancel any time</p>
        </div>
      </section>

      {/* ── Problem ──────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <h2 className="text-3xl lg:text-4xl font-bold text-center mb-10">Sound Familiar?</h2>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              "Clients tell you they're budgeting but can't show you the numbers.",
              "Sessions start with 10 minutes of catching up on what happened since last time.",
              "You give great advice but have no way to see if it's being followed.",
              "Spreadsheets get shared once then go stale.",
            ].map((problem) => (
              <li key={problem} className="bg-stone-50 rounded-2xl p-6 text-slate-700 leading-relaxed">
                {problem}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <h2 className="text-3xl lg:text-4xl font-bold text-center mb-12">How Compound Works for Coaches</h2>
          <ol className="grid grid-cols-1 md:grid-cols-4 gap-6">
            {[
              { n: 1, title: "Sign up in two minutes",      body: "Tell us about your practice and you’re in. Two minutes to your dashboard." },
              { n: 2, title: "Invite your clients",          body: "Send an email — they set up their free Compound account in minutes." },
              { n: 3, title: "See every client's live data", body: "Budgets, accounts, transactions — read-only, updated in real time." },
              { n: 4, title: "Walk into every session ready", body: "Start every conversation already knowing where they stand." },
            ].map((step) => (
              <li key={step.n} className="bg-white rounded-2xl p-6">
                <div className="w-10 h-10 rounded-full bg-brand-green text-white flex items-center justify-center font-bold mb-4">
                  {step.n}
                </div>
                <h3 className="font-bold text-lg mb-2">{step.title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── Features ─────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <h2 className="text-3xl lg:text-4xl font-bold text-center mb-12">What You Get</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              { title: "Live client dashboard",         body: "See every client at a glance — connection status, budget health, last activity." },
              { title: "Real transaction data",         body: "Not self-reported estimates. Actual bank transactions, categorised and current." },
              { title: "Session notes",                 body: "Private notes attached to each client. Encrypted at rest. Clients never see them." },
              { title: "Client invitation system",      body: "Onboard existing clients in minutes — one email, one signup link." },
              { title: "Read-only access",              body: "You see everything. You change nothing. Clients keep full control of their data." },
              { title: "Your clients control their data", body: "They can disconnect from you at any time. Trust is the product." },
            ].map((f) => (
              <div key={f.title} className="bg-stone-50 rounded-2xl p-6">
                <h3 className="font-bold text-lg mb-2 text-brand-green">{f.title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Trust ────────────────────────────────────────────────────────── */}
      <section className="bg-brand-green text-white">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-16 text-center">
          <h2 className="text-2xl lg:text-3xl font-bold mb-4">Built for the Way Coaches Actually Work.</h2>
          <p className="text-base lg:text-lg leading-relaxed opacity-90">
            Compound exists because the tool every financial coach wanted didn&apos;t exist yet — live client data, encrypted session notes, and a real budgeting app the client actually uses.
          </p>
        </div>
      </section>

      {/* ── Pricing ──────────────────────────────────────────────────────── */}
      <section id="pricing" className="bg-white">
        <div className="max-w-5xl mx-auto px-6 lg:px-10 py-20">
          <h2 className="text-3xl lg:text-4xl font-bold text-center mb-2">Coach Plans</h2>
          <p className="text-sm text-slate-500 text-center mb-12">7-day free trial on every plan · cancel any time · all plans include unlimited sessions and notes</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {PLAN_TIERS.map((tier) => (
              <div
                key={tier.name}
                className={`rounded-2xl p-8 border-2 ${tier.featured ? "border-brand-green bg-brand-green-light" : "border-stone-200 bg-white"}`}
              >
                {tier.featured && (
                  <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-2">Most popular</p>
                )}
                <h3 className="text-xl font-bold mb-2">{tier.name}</h3>
                <p className="text-3xl font-bold text-brand-black mb-1">${tier.priceUsd}<span className="text-base font-normal text-slate-500">/mo</span></p>
                <p className="text-sm text-slate-600 mb-6">{tier.cap}</p>
                <p className="text-xs text-slate-500 leading-relaxed">{tier.description}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500 text-center mt-10 max-w-xl mx-auto">
            Your clients use Compound&apos;s consumer plan at $12/month. Or cover their subscription as part of your coaching package.
          </p>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section className="bg-brand-cream">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-20">
          <h2 className="text-3xl lg:text-4xl font-bold text-center mb-10">Common Questions</h2>
          <div className="space-y-5">
            {[
              { q: "What do my clients see vs. what I see?",
                a: "Your clients see the full Compound app — budget, transactions, goals, accounts. You see the same data, read-only. They never see your session notes." },
              { q: "Can my clients remove my access?",
                a: "Yes, anytime — from their settings page. We surface every coach access in their transparency log so trust stays mutual." },
              { q: "Is client financial data secure?",
                a: "Yes. Bank tokens are encrypted with AES-256-GCM. RLS policies enforce that only the customer, their connected coach, and platform admin can read their rows." },
              { q: "How does client billing work?",
                a: "Each client pays $12/month for the Compound consumer app. Your coach plan covers the platform fee for you, separate from their subscription." },
              { q: "What happens to my clients if I cancel?",
                a: "Their data is untouched. They keep their Compound account. The coach connection stays in our records but you lose dashboard access until you resubscribe." },
              { q: "Who can sign up?",
                a: "Any financial coach, advisor, or planner. We collect a short profile (background + how you work with clients) when you sign up — used to populate your directory card. Self-serve sign-up; no approval window." },
            ].map((item) => (
              <details key={item.q} className="bg-white rounded-2xl p-6 group">
                <summary className="font-bold cursor-pointer list-none flex items-center justify-between">
                  {item.q}
                  <span className="text-brand-green text-xl group-open:rotate-45 transition-transform">+</span>
                </summary>
                <p className="mt-4 text-sm text-slate-600 leading-relaxed">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Final CTA ────────────────────────────────────────────────────── */}
      <section className="bg-white">
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-20 text-center">
          <h2 className="text-3xl lg:text-4xl font-bold mb-6">Ready to Upgrade Your Coaching Practice?</h2>
          <Link
            href="/coaches/apply"
            className="inline-block px-10 py-5 rounded-xl bg-brand-green text-white font-bold text-base hover:bg-brand-green/85"
          >
            Start Your Free Trial
          </Link>
          <p className="mt-4 text-xs text-slate-500">7 days free · no credit card required</p>
        </div>
      </section>
    </main>
  );
}
