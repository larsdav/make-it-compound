import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import DebtPayoffCalculator from "@/components/calculators/DebtPayoffCalculator";
import JsonLd from "@/components/seo/JsonLd";
import RelatedTools from "../RelatedTools";
import { resourceBreadcrumb } from "../breadcrumb";

export const metadata: Metadata = {
  title: "Debt Payoff Calculator — Free Tool",
  description:
    "Enter your balances, interest rates, and monthly payments — see exactly when you'll be debt-free and how much interest you'll save with the avalanche or snowball method.",
  alternates: { canonical: "/resources/debt-payoff-calculator" },
  openGraph: {
    title: "Free Debt Payoff Calculator | Make It Compound",
    description:
      "Find out exactly when you'll be debt-free. Compare minimum payments, debt snowball, and debt avalanche side by side.",
  },
};

export default function DebtPayoffCalculatorPage() {
  return (
    <>
      <JsonLd data={resourceBreadcrumb("Debt Payoff Calculator", "debt-payoff-calculator")} />
      <PageHero
        eyebrow="Free Tool"
        headline="Debt Payoff Calculator"
        subtitle="Enter your balances, interest rates, and monthly payments — see exactly when you'll be debt-free and how much interest you'll save."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <DebtPayoffCalculator />
          <p className="mt-8 text-xs text-gray-500 leading-relaxed">
            <strong className="text-gray-600">Disclaimer:</strong> This calculator is provided for
            educational and informational purposes only and produces estimates based on the figures
            you enter. It assumes fixed interest rates and payments and does not account for fees,
            rate changes, or other terms specific to your accounts. It does not constitute financial,
            investment, tax, or legal advice. Consult a qualified professional before making
            financial decisions. See our{" "}
            <Link href="/disclaimer" className="underline hover:text-brand-green">
              full disclaimer
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── Related tools ── */}
      <RelatedTools current="debt-payoff-calculator" />

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Want a real plan?
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Turn These Numbers Into a Game Plan
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            A calculator shows the math. Compound builds the habit — track every
            dollar, watch your payoff plan progress in real time, and see exactly
            what your debt is costing you each year.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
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
