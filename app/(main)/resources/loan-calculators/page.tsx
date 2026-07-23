import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import LoanCalculators from "@/components/calculators/LoanCalculators";
import JsonLd from "@/components/seo/JsonLd";
import RelatedTools from "../RelatedTools";
import { resourceBreadcrumb } from "../breadcrumb";
import { SITE_URL } from "@/lib/constants";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "APR & Loan Cost Calculators",
  description:
    "See what borrowing really costs. Calculate true APR (with fees), APY compounding on savings, and the full cost of any loan or credit card.",
  alternates: { canonical: "/resources/loan-calculators" },
  openGraph: {
    title: "APR, APY & Cost of Debt Calculators | Make It Compound",
    description:
      "Three free calculators that cut through the jargon — see your true borrowing cost, how compounding works, and the full price tag of any loan.",
    url: `${SITE_URL}/resources/loan-calculators`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

// Visible FAQ below mirrors this exactly — JSON-LD must match on-page content.
const FAQ = [
  {
    q: "What's the difference between interest rate and APR?",
    a: "Interest rate is the cost of borrowing the principal alone. APR adds in required fees and closing costs and spreads them over the loan term, so it's usually the higher number and the better one for comparing offers with different fee structures.",
  },
  {
    q: "What does APY mean, and how is it different from APR?",
    a: "APY (annual percentage yield) measures what you earn on savings, including the effect of compounding; APR measures what you pay to borrow. They describe opposite sides of the same math — compounding frequency — which is why the loan calculators above group them together.",
  },
  {
    q: "Why does it feel like my loan balance barely moves in the first few years?",
    a: "Because amortized payments are interest-heavy early on. Interest is charged on the remaining balance, which is largest at the start, so most of an early payment covers interest and only a small slice reduces principal. That mix flips gradually as the balance shrinks.",
  },
  {
    q: "Does a lower APR always mean the cheapest loan?",
    a: "Almost always, since APR already bakes in fees — but only when comparing loans of the same term and structure. A shorter-term loan can carry a higher APR yet cost less in total interest simply because it's paid off faster; always check total cost, not just the rate.",
  },
  {
    q: "Do these calculators account for my lender's specific fees and terms?",
    a: "No — they estimate based on the rate, amount, term, and fees you enter. Real loans can include rate locks, variable-rate resets, prepayment penalties, or fee structures these general-purpose tools don't model; check your loan documents or ask your lender for exact figures.",
  },
];

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

const webApplicationJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "APR, APY & Cost of Debt",
  url: `${SITE_URL}/resources/loan-calculators`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function LoanCalculatorsPage() {
  return (
    <>
      <JsonLd data={resourceBreadcrumb("APR, APY & Loan Cost Calculators", "loan-calculators")} />
      <JsonLd data={faqJsonLd} />
      <JsonLd data={webApplicationJsonLd} />
      <PageHero
        eyebrow="Free Tools"
        headline="APR, APY & Cost of Debt"
        subtitle="Three calculators that translate financial jargon into plain dollars — so you know exactly what borrowing costs and what saving earns."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <LoanCalculators />
          <p className="mt-8 text-xs text-gray-500 leading-relaxed">
            <strong className="text-gray-600">Disclaimer:</strong> These calculators are provided for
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

      {/* ── APR vs interest rate, amortization ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            APR vs. Interest Rate (and Why Early Payments Feel Wasted)
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            The rate printed on your loan documents and the APR are not the same number, and the
            gap matters more than most borrowers realize.
          </p>
          <p className="text-gray-600 leading-relaxed mb-4">
            <strong>Interest rate</strong> is the raw cost of borrowing the principal, expressed as
            a yearly percentage. <strong>APR</strong> folds that rate together with required fees,
            closing costs, and points, spreading them across the loan term so you can compare loans
            with different fee structures on equal footing. Two loans with an identical interest
            rate can carry different APRs, and the one with more fees isn&apos;t actually cheaper
            just because its headline rate matches.
          </p>
          <p className="text-gray-600 leading-relaxed mb-4">
            <strong>Amortization</strong> is the schedule that turns a loan balance into a series of
            flat payments. Each payment covers that period&apos;s interest first, and whatever is
            left over reduces principal. Because interest is calculated on the remaining balance,
            and the remaining balance is highest at the start, the earliest payments are mostly
            interest and the latest payments are mostly principal — even though the payment amount
            itself stays constant for the life of a fixed-rate loan.
          </p>
          <p className="text-gray-600 leading-relaxed">
            That front-loading is why paying extra early in a loan&apos;s term saves more total
            interest than paying the same extra amount later. An early extra payment skips interest
            that would otherwise accrue on that principal for years to come, while a late extra
            payment only skips interest for the handful of remaining months. It&apos;s also why
            refinancing resets the clock: a new loan starts the interest-heavy schedule over again,
            even at a lower rate.
          </p>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Loan Costs, Answered
          </Heading>
          <div className="space-y-6">
            {FAQ.map(({ q, a }) => (
              <div key={q} className="bg-white rounded-2xl shadow-sm p-6">
                <h3 className="font-bold text-brand-black mb-2">{q}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Related tools ── */}
      <RelatedTools current="loan-calculators" />

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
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
