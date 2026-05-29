import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import LoanCalculators from "@/components/calculators/LoanCalculators";

export const metadata: Metadata = {
  title: "APR, APY & Loan Cost Calculators — Free Tools",
  description:
    "Understand what you're really paying to borrow. Calculate true APR (including fees), see how APY compounding grows savings, and find the full cost of any loan — mortgage, auto, student, or credit card.",
  openGraph: {
    title: "APR, APY & Cost of Debt Calculators | Make It Compound",
    description:
      "Three free calculators that cut through the jargon — see your true borrowing cost, how compounding works, and the full price tag of any loan.",
  },
};

export default function LoanCalculatorsPage() {
  return (
    <>
      <PageHero
        eyebrow="Free Tools"
        headline="APR, APY & Cost of Debt"
        subtitle="Three calculators that translate financial jargon into plain dollars — so you know exactly what borrowing costs and what saving earns."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <LoanCalculators />
          <p className="mt-8 text-xs text-slate-500 leading-relaxed">
            <strong className="text-slate-600">Disclaimer:</strong> These calculators are provided for
            educational and informational purposes only and produce estimates based on the figures you
            enter. Actual APR, APY, and total borrowing costs depend on your lender&apos;s terms, fees,
            and compounding method and may differ from these results. Nothing here constitutes
            financial, investment, tax, or legal advice. Consult a qualified professional before making
            financial decisions. See our{" "}
            <Link href="/disclaimer" className="underline hover:text-brand-green">
              full disclaimer
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── Related tools ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-6">Related tools</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Link
              href="/resources/debt-payoff-calculator"
              className="group bg-brand-cream rounded-2xl p-5 flex items-start gap-4 hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 rounded-xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                </svg>
              </div>
              <div>
                <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                  Debt Payoff Calculator
                </p>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Compare Snowball vs Avalanche — see exactly when you&apos;ll be debt-free.
                </p>
              </div>
            </Link>
            <Link
              href="/resources"
              className="group bg-brand-cream rounded-2xl p-5 flex items-start gap-4 hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 rounded-xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 6h16M4 10h16M4 14h8m-8 4h4" />
                </svg>
              </div>
              <div>
                <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                  All Free Resources
                </p>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Templates, guides, checklists, and more — all free.
                </p>
              </div>
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-brand-green py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Want a real plan?
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Turn the Numbers Into a Strategy
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            A calculator shows what something costs. Compound shows you what to do about it —
            track every dollar, build a real budget, and watch your plan come together.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-amber-400 transition-colors text-sm"
            >
              Try Compound Free
            </Link>
            <Link
              href="/resources"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              More Free Tools
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
