import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import Accordion from "@/components/ui/Accordion";
import PageHero from "@/components/layout/PageHero";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { SITE_URL } from "@/lib/constants";
import {
  PRICE_MONTHLY_USD as MONTHLY_USD,
  PRICE_ANNUAL_USD  as ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_PCT as SAVINGS_PCT,
  PRICE_PLUS_MONTHLY_USD as PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD  as PLUS_ANNUAL_USD,
  PRICE_PLUS_ANNUAL_SAVINGS_PCT as PLUS_SAVINGS_PCT,
  COACH_TIERS,
} from "@/app/(main)/_home/pricing-constants";
import { COACH_SEAT_OVERAGE_USD } from "@/lib/coach/plans";
import HubSpotChat from "@/components/marketing/HubSpotChat";

export const metadata: Metadata = {
  title: "Pricing — Individuals & Coaches",
  description: "Compound plans for every budget: individuals start at $9.99/mo, coaches from $79/mo with sponsored client seats included. Free trial on every plan.",
  alternates: { canonical: "/pricing" },
};


// Clustered under labeled sub-headings (2026-07-10 UI audit) so a 10- and an
// 11-item flat checkmark list each read as digestible groups. Every original
// item is preserved — just grouped.
const COACH_FEATURE_GROUPS: { label: string; items: string[] }[] = [
  {
    label: "Live client data",
    items: [
      "Live read-only dashboard for every client",
      "Per-client cash-flow trends and budget-health scores",
      "Full transparency log — clients see every access",
    ],
  },
  {
    label: "Coaching workflow",
    items: [
      "Encrypted, coach-private session notes",
      "One-click client invitation system",
      "Assign each client a budgeting method — or build your own custom framework",
      "Client activity feed between sessions",
    ],
  },
  {
    label: "Plan & billing",
    items: [
      "Sponsored client seats — your plan covers your clients' app subscriptions",
      "Your own Compound app included (no extra subscription)",
      "Cancel any time",
    ],
  },
];

// Everything in the entry tier. The Plus-only surfaces (Ask AI, AI receipt
// scanning, investing projections, precision bank-powered bill tracking,
// automatic home valuation, tax export, HSA vault, FIRE plan) live in
// PLUS_EXTRAS — keep this split in sync with the server
// gate (lib/billing/tier.ts). Monthly report PDFs and the pattern-based
// subscription detector are BASE.
const BASE_FEATURE_GROUPS: { label: string; items: string[] }[] = [
  {
    label: "Everyday budgeting",
    items: [
      "Connect unlimited bank accounts via Plaid",
      "Auto-categorize transactions with AI",
      "Receipt & document capture on every transaction",
      "Six budgeting methods — envelope, zero-based, 50/30/20, and more",
      "Monthly budgets with rollover and cover-from-category",
    ],
  },
  {
    label: "Planning & goals",
    items: [
      "Savings goals, debt payoff, sinking funds",
      "12-week cash-flow forecast",
      "Spending analytics & net-worth tracking",
      "Year-end tax category map",
    ],
  },
  {
    label: "Account & sharing",
    items: [
      "One subscription covers your whole household",
      "Optional read-only access for a coach",
      "Export your data any time",
    ],
  },
];

// The Plus-only extras, enforced server-side by `plan_tier='plus'`.
const PLUS_EXTRAS = [
  "Ask Compound — AI answers about your spending, budgets, and goals",
  "AI receipt scanning — reads the merchant, total, and line items to suggest categories or a split",
  "Investment & retirement projections",
  "FIRE plan — your work-optional date from live numbers, a contribution priority tracker, and instant what-if levers",
  "HSA vault — track out-of-pocket medical expenses with receipt evidence and a one-click reimbursement packet",
  "Precision bill tracking — exact due dates and amounts straight from your bank",
  "Automatic home value tracking, refreshed monthly",
  "Year-end tax summary export for your accountant",
  "Tax receipts download — every receipt on a tax-relevant transaction, zipped for your CPA",
];

const PRIVACY_POINTS = [
  {
    title: "Never Sold, Never Shared",
    body: "Your transactions and balances are never sold to anyone or shared with advertisers. No ad networks, no data brokers.",
  },
  {
    title: "Bank-Level Encryption",
    body: "Plaid access tokens are encrypted with AES-256-GCM and your data is encrypted at rest. Queries are scoped per-user.",
  },
  {
    title: "Read-Only Bank Access",
    body: "We connect through Plaid, so we never see your bank credentials and can never move your money — we can only read balances and transactions.",
  },
  {
    title: "Export or Delete Any Time",
    body: "Your data is yours: download everything whenever you want, or delete your account and have it permanently erased.",
  },
];

const FAQ = [
  {
    q: "Who is the coach plan for?",
    a: "Financial coaches, advisors, planners — anyone running a money-coaching practice with a book of clients. Apply at /coaches/apply — every application is reviewed before we grant access to client financial data. You'll hear back within 2 business days.",
  },
  {
    q: "Does my coach plan include my own Compound app?",
    a: "Yes. Every coach plan includes your own Compound subscription so you can use the tool on your own money, side-by-side with your clients.",
  },
  {
    q: "How does client billing work?",
    a: `Your plan includes sponsored client seats — 10 on Starter, 30 on Growth, 50 on Pro. Sponsoring a client covers their Compound subscription, so they never see a bill. Beyond your included seats, extra seats are $${COACH_SEAT_OVERAGE_USD}/month each, or a client can subscribe on their own at $${MONTHLY_USD}/month (or $${ANNUAL_USD}/year). Your own Compound app is always included.`,
  },
  {
    q: "What happens if I cancel?",
    a: "Your clients keep their Compound accounts untouched. You lose dashboard access. Clients on a sponsored seat get a 14-day grace period to start their own subscription — their data is never touched. The coach connection stays in our records and is restored if you resubscribe.",
  },
  {
    q: "Can I use Compound just for myself, without coaching?",
    a: `Yes. Compound is a complete budgeting app on its own — start a ${TRIAL_DAYS}-day free trial at $${MONTHLY_USD}/month. The coach features are entirely separate.`,
  },
  {
    q: "Is client financial data secure?",
    a: "Plaid access tokens are encrypted with AES-256-GCM. Session notes are encrypted at rest. Queries are scoped per-user — only the customer, their connected coach, and the platform admin can read their rows.",
  },
];

export default function PricingPage() {
  return (
    <main className="bg-brand-cream min-h-screen">
      <HubSpotChat />
      {/* ── Hero ──────────────────────────────────────────── */}
      <PageHero
        eyebrow="Coach Plans"
        headline="Pricing Built Around Your Client Load."
        subtitle="Apply to join — we review every application within 2 business days. 34-day free trial once approved; a card is required to start, but you're not charged until the trial ends."
        align="center"
        footnote={
          <Link
            href="/coaches/demo"
            className="text-sm font-semibold text-gold-light underline underline-offset-4 hover:text-gold transition-colors"
          >
            See a sample client dashboard first — no signup →
          </Link>
        }
      />

      {/* ── Coach tiers ───────────────────────────────────── */}
      <section className="px-4 sm:px-6 lg:px-8 py-16 lg:py-24">
        <div className="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-6">
          {COACH_TIERS.map((tier) => (
            <div
              key={tier.name}
              className={`rounded-2xl p-8 shadow-sm border-2 relative flex flex-col ${
                tier.featured
                  ? "bg-gradient-deep-evergreen border-transparent"
                  : "bg-white border-stone-100"
              }`}
            >
              {tier.featured && (
                <span className="absolute -top-3 left-6 bg-gradient-gold text-ink text-xs font-bold px-3 py-1 rounded-full">
                  Most popular
                </span>
              )}
              <h2 className={`text-xl font-bold mb-1 ${tier.featured ? "text-paper" : "text-brand-black"}`}>{tier.name}</h2>
              <p className={`text-sm mb-1 ${tier.featured ? "text-paper/70" : "text-gray-500"}`}>{tier.cap}</p>
              <p className={`text-sm font-semibold mb-1 ${tier.featured ? "text-gold-light" : "text-brand-green"}`}>{tier.includedSponsoredSeats} sponsored client seats included</p>
              <p className={`text-xs mb-6 ${tier.featured ? "text-paper/60" : "text-gray-400"}`}>+${COACH_SEAT_OVERAGE_USD}/mo per extra seat</p>
              <p className="mb-1">
                <span className={`text-5xl font-bold ${tier.featured ? "text-paper" : "text-brand-black"}`}>${tier.priceUsd}</span>
                <span className={`text-sm ml-1 ${tier.featured ? "text-paper/70" : "text-gray-500"}`}>/ month</span>
              </p>
              <p className={`text-xs mb-6 ${tier.featured ? "text-paper/70" : "text-gray-500"}`}>{tier.description}</p>
              <Link
                href="/coaches/apply"
                className={`block w-full py-3 text-center rounded-xl font-semibold text-sm transition-colors mt-auto ${
                  tier.featured
                    ? "bg-gold text-white hover:bg-gold-light hover:text-ink"
                    : "bg-stone-100 text-brand-black hover:bg-stone-200"
                }`}
              >
                Apply as a Coach
              </Link>
            </div>
          ))}
        </div>

        <div className="max-w-2xl mx-auto mt-10 bg-white rounded-2xl p-8 shadow-sm">
          <h3 className="text-sm font-bold text-brand-black uppercase tracking-wider mb-6">Every Coach Plan Includes</h3>
          <div className="space-y-5">
            {COACH_FEATURE_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="text-xs font-semibold text-brand-green uppercase tracking-wider mb-2">
                  {group.label}
                </p>
                <ul className="space-y-2.5">
                  {group.items.map((f) => (
                    <li key={f} className="flex items-start gap-3 text-sm text-gray-700">
                      <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
                      {f}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Individuals (Base vs Plus) ────────────────────── */}
      <section className="px-4 sm:px-6 lg:px-8 pb-16 lg:pb-24">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-10">
            <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-3">For Individuals</p>
            <Heading level={2} className="mb-3">
              Just Want the App for Yourself?
            </Heading>
            <p className="text-gray-600 leading-relaxed max-w-xl mx-auto">
              Compound is a serious budgeting app on its own — no coach required.
              Start a {TRIAL_DAYS}-day free trial — no card required; pick Base
              or Plus when you subscribe.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
            {/* Base */}
            <div className="bg-white rounded-2xl p-8 shadow-sm border-2 border-stone-100 flex flex-col">
              <h3 className="text-xl font-bold text-brand-black mb-1">Base</h3>
              <p className="text-sm text-gray-500 mb-4">Everything you need to run your money.</p>
              <p className="mb-1">
                <span className="text-4xl font-bold text-brand-black">${MONTHLY_USD}</span>
                <span className="text-gray-500 text-sm ml-1">/mo</span>
              </p>
              <p className="text-xs text-gray-500 mb-6">or ${ANNUAL_USD}/year — save {SAVINGS_PCT}%</p>
              <Link
                href="/signup"
                className="block text-center py-3 bg-stone-100 text-brand-black rounded-xl font-semibold text-sm hover:bg-stone-200 transition-colors"
              >
                Start Free Trial
              </Link>
              <div className="space-y-4 mt-6">
                {BASE_FEATURE_GROUPS.map((group) => (
                  <div key={group.label}>
                    <p className="text-xs font-semibold text-brand-green uppercase tracking-wider mb-2">
                      {group.label}
                    </p>
                    <ul className="space-y-2.5 text-sm text-gray-700">
                      {group.items.map((f) => (
                        <li key={f} className="flex items-start gap-2.5">
                          <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
                          {f}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>

            {/* Plus */}
            <div className="bg-gradient-deep-evergreen rounded-2xl p-8 shadow-sm border-2 border-transparent relative flex flex-col">
              <span className="absolute -top-3 left-6 bg-gradient-gold text-ink text-xs font-bold px-3 py-1 rounded-full">
                Most features
              </span>
              <h3 className="text-xl font-bold text-paper mb-1">Plus</h3>
              <p className="text-sm text-paper/70 mb-4">Base, plus AI, investing, bill, and tax tools.</p>
              <p className="mb-1">
                <span className="text-4xl font-bold text-paper">${PLUS_MONTHLY_USD}</span>
                <span className="text-paper/70 text-sm ml-1">/mo</span>
              </p>
              <p className="text-xs text-gold-light mb-6">or ${PLUS_ANNUAL_USD}/year — save {PLUS_SAVINGS_PCT}%</p>
              <Link
                href="/signup?tier=plus"
                className="block text-center py-3 bg-gold text-white rounded-xl font-semibold text-sm hover:bg-gold-light hover:text-ink transition-colors"
              >
                Start Free Trial
              </Link>
              <p className="text-xs font-bold text-paper/80 uppercase tracking-wider mt-6 mb-2">Everything in Base, plus</p>
              <ul className="space-y-2.5 text-sm text-paper/90">
                {PLUS_EXTRAS.map((f) => (
                  <li key={f} className="flex items-start gap-2.5">
                    <span className="text-gold-light mt-0.5" aria-hidden="true">✓</span>
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <p className="text-xs text-gray-500 text-center mt-6">
            {TRIAL_DAYS} days free · no card required · cancel anytime · choose Base or Plus when you subscribe
          </p>
        </div>
      </section>

      {/* ── Privacy / trust ──────────────────────────────── */}
      <section className="px-4 sm:px-6 lg:px-8 pb-16 lg:pb-24">
        <div className="max-w-4xl mx-auto bg-gradient-deep-evergreen rounded-3xl p-8 lg:p-12 text-center">
          <p className="text-xs font-bold text-gold-light uppercase tracking-widest mb-3">Your data is yours</p>
          <Heading level={2} className="text-paper mb-3">
            We Sell Software, Not Your Data.
          </Heading>
          <p className="text-paper/70 max-w-xl mx-auto mb-10 leading-relaxed">
            You pay for Compound, so your financial data is never the product.
            We don&rsquo;t sell it, we don&rsquo;t share it with advertisers, and
            there are no ads in the app — ever.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6 text-left max-w-2xl mx-auto">
            {PRIVACY_POINTS.map((p) => (
              <div key={p.title} className="flex items-start gap-3">
                <span className="text-mint mt-0.5 shrink-0" aria-hidden="true">✓</span>
                <div>
                  <p className="text-paper font-semibold text-sm mb-0.5">{p.title}</p>
                  <p className="text-paper/60 text-sm leading-relaxed">{p.body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────── */}
      <section className="px-4 sm:px-6 lg:px-8 pb-20 lg:pb-28">
        <div className="max-w-2xl mx-auto">
          <Heading level={2} className="text-center mb-8">Frequently Asked Questions</Heading>
          <div className="bg-white rounded-2xl shadow-sm px-6 lg:px-8">
            <Accordion items={FAQ.map((item) => ({ question: item.q, answer: item.a }))} />
          </div>
        </div>
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Product",
          name: "Compound for Coaches",
          description:
            "Practice-management and live, read-only client budgeting dashboard for financial coaches, advisors, and planners. Every plan includes your own Compound app.",
          brand: { "@type": "Brand", name: "Make It Compound" },
          offers: {
            "@type": "AggregateOffer",
            priceCurrency: "USD",
            lowPrice: Math.min(...COACH_TIERS.map((t) => t.priceUsd)),
            highPrice: Math.max(...COACH_TIERS.map((t) => t.priceUsd)),
            offerCount: COACH_TIERS.length,
            offers: COACH_TIERS.map((tier) => ({
              "@type": "Offer",
              name: `${tier.name} — ${tier.cap}`,
              price: String(tier.priceUsd),
              priceCurrency: "USD",
              priceSpecification: {
                "@type": "UnitPriceSpecification",
                price: String(tier.priceUsd),
                priceCurrency: "USD",
                billingDuration: "P1M",
              },
              url: "https://makeitcompound.com/pricing",
              availability: "https://schema.org/InStock",
            })),
          },
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Product",
          name: "Compound",
          description: "Personal budgeting app with automatic transaction categorization, six budgeting methods, and net-worth tracking.",
          brand: { "@type": "Organization", name: "Make It Compound" },
          offers: [
            {
              "@type": "Offer",
              name: "Base — Monthly",
              price: String(MONTHLY_USD),
              priceCurrency: "USD",
              url: `${SITE_URL}/pricing`,
              availability: "https://schema.org/InStock",
            },
            {
              "@type": "Offer",
              name: "Base — Annual",
              price: String(ANNUAL_USD),
              priceCurrency: "USD",
              url: `${SITE_URL}/pricing`,
              availability: "https://schema.org/InStock",
            },
            {
              "@type": "Offer",
              name: "Plus — Monthly",
              price: String(PLUS_MONTHLY_USD),
              priceCurrency: "USD",
              url: `${SITE_URL}/pricing`,
              availability: "https://schema.org/InStock",
            },
            {
              "@type": "Offer",
              name: "Plus — Annual",
              price: String(PLUS_ANNUAL_USD),
              priceCurrency: "USD",
              url: `${SITE_URL}/pricing`,
              availability: "https://schema.org/InStock",
            },
          ],
        }}
      />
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
