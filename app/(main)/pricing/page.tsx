import type { Metadata } from "next";
import Link from "next/link";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import {
  PRICE_MONTHLY_USD as MONTHLY_USD,
  PRICE_ANNUAL_USD  as ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_PCT as SAVINGS_PCT,
  PRICE_ANNUAL_SAVINGS_USD as SAVINGS_USD,
} from "@/app/(main)/_home/pricing-constants";

export const metadata: Metadata = {
  title: "Pricing — Compound",
  description: "Simple pricing for Compound. Start with a 14-day free trial — no credit card required.",
  alternates: { canonical: "/pricing" },
};

const FEATURES = [
  "Connect unlimited bank accounts via Plaid",
  "Auto-categorise transactions",
  "Monthly budgets with rollover",
  "Track savings goals and debt payoff",
  "Cash-flow analytics",
  "Connect an optional financial coach (read-only)",
  "Export your data any time",
];

const FAQ = [
  {
    q: "What is Plaid and is it safe?",
    a: "Plaid is a regulated service used by Venmo, Robinhood, and thousands of other apps to securely connect bank accounts. Your bank credentials go directly to Plaid — we never see them. We only receive read-only balances and transactions.",
  },
  {
    q: "Can I cancel anytime?",
    a: "Yes. Cancel from your settings any time and you keep access through the end of the billing period. After that your account becomes read-only and you can export your data; nothing is deleted unless you explicitly request it.",
  },
  {
    q: "What happens when my trial ends?",
    a: "We'll prompt you to add a payment method 3 days before your 14-day trial ends. If you don't, your access pauses until you subscribe — your data stays safe.",
  },
  {
    q: "What does a financial coach connection do?",
    a: "Optional. If you work with one of our coaches, they can view your budget and transactions (read-only) so coaching sessions focus on decisions. They can never make changes. You can disconnect any time.",
  },
  {
    q: "Is my financial data secure?",
    a: "Everything is encrypted at rest and in transit. Plaid access tokens use field-level encryption. We're built on Supabase with row-level security on every table — no engineer can casually access your data.",
  },
];

export default function PricingPage() {
  return (
    <main className="bg-brand-cream min-h-screen">
      <section className="px-6 pt-16 pb-12 text-center">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Pricing</p>
        <h1 className="text-4xl lg:text-5xl font-bold text-brand-black mb-4 max-w-2xl mx-auto leading-tight">
          Simple pricing for Compound. Free for {TRIAL_DAYS} days.
        </h1>
        <p className="text-lg text-slate-600 max-w-xl mx-auto">
          No credit card required to start. Cancel anytime.
        </p>
      </section>

      <section className="px-6 pb-16">
        <div className="max-w-4xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Annual first — anchor on the better-value plan. */}
          <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border-2 border-brand-green relative">
            <span className="absolute -top-3 left-6 bg-brand-green text-white text-xs font-bold px-3 py-1 rounded-full">
              Most popular
            </span>
            <span className="absolute -top-3 right-6 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
              Save ${SAVINGS_USD}/year
            </span>
            <h2 className="text-xl font-bold text-brand-black mb-1">Annual</h2>
            <p className="text-sm text-slate-500 mb-6">Best value · {SAVINGS_PCT}% off</p>
            <p className="mb-1">
              <span className="text-5xl font-bold text-brand-black">${ANNUAL_USD}</span>
              <span className="text-slate-500 text-sm ml-1">/ year</span>
            </p>
            <p className="text-sm text-slate-400 mb-2">
              Just ${(ANNUAL_USD / 12).toFixed(2)}/mo, billed annually
            </p>
            <p className="text-xs text-brand-green font-semibold mb-6">
              🔒 Lock in today&apos;s price
            </p>
            <Link
              href="/signup?plan=annual"
              className="block w-full py-3 text-center bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors"
            >
              Start free trial
            </Link>
            <p className="text-xs text-slate-400 mt-3 text-center">14 days free</p>
          </div>

          <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-stone-100">
            <h2 className="text-xl font-bold text-brand-black mb-1">Monthly</h2>
            <p className="text-sm text-slate-500 mb-6">Most flexible</p>
            <p className="mb-8">
              <span className="text-5xl font-bold text-brand-black">${MONTHLY_USD}</span>
              <span className="text-slate-500 text-sm ml-1">/ month</span>
            </p>
            <Link
              href="/signup?plan=monthly"
              className="block w-full py-3 text-center bg-stone-100 text-brand-black rounded-xl font-semibold text-sm hover:bg-stone-200 transition-colors"
            >
              Start free trial
            </Link>
            <p className="text-xs text-slate-400 mt-3 text-center">14 days free</p>
          </div>
        </div>

        <div className="max-w-2xl mx-auto mt-10 bg-white rounded-2xl p-8 shadow-sm">
          <h3 className="text-sm font-bold text-brand-black uppercase tracking-wider mb-4">Both plans include</h3>
          <ul className="space-y-2.5">
            {FEATURES.map((f) => (
              <li key={f} className="flex items-start gap-3 text-sm text-slate-700">
                <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
                {f}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="px-6 pb-24">
        <div className="max-w-2xl mx-auto">
          <h2 className="text-2xl font-bold text-brand-black text-center mb-8">Frequently asked questions</h2>
          <div className="space-y-3">
            {FAQ.map((item, i) => (
              <details key={i} className="bg-white rounded-xl p-5 shadow-sm group">
                <summary className="font-semibold text-brand-black cursor-pointer list-none flex justify-between items-center">
                  {item.q}
                  <span className="text-slate-400 group-open:rotate-180 transition-transform" aria-hidden="true">▾</span>
                </summary>
                <p className="text-sm text-slate-600 mt-3 leading-relaxed">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
