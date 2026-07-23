import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import DebtPayoffCalculator from "@/components/calculators/DebtPayoffCalculator";
import JsonLd from "@/components/seo/JsonLd";
import RelatedTools from "../RelatedTools";
import { resourceBreadcrumb } from "../breadcrumb";
import { SITE_URL } from "@/lib/constants";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Debt Payoff Calculator — Free Tool",
  description:
    "Enter your balances, rates, and payments — see exactly when you'll be debt-free and how much interest you'll save with avalanche or snowball.",
  alternates: { canonical: "/resources/debt-payoff-calculator" },
  openGraph: {
    title: "Free Debt Payoff Calculator | Make It Compound",
    description:
      "Find out exactly when you'll be debt-free. Compare minimum payments, debt snowball, and debt avalanche side by side.",
    url: `${SITE_URL}/resources/debt-payoff-calculator`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

// Visible FAQ below mirrors this exactly — JSON-LD must match on-page content.
const FAQ = [
  {
    q: "What's the difference between the debt snowball and the debt avalanche method?",
    a: "Both send every payment above the minimums toward one target balance while paying minimums everywhere else, then move to the next target once one balance hits zero. Avalanche picks the target by highest interest rate; snowball picks it by smallest balance. The order is the only difference — your required minimum payments stay the same either way.",
  },
  {
    q: "Which method actually saves more money?",
    a: "Avalanche is always at least as cheap in total interest, since it always attacks the balance costing you the most first. The gap between the two methods is usually small when your rates are close together and larger when one balance carries a much higher rate — try both in the calculator above to see your own gap.",
  },
  {
    q: "Why would anyone use snowball if avalanche saves more?",
    a: "Because finishing the plan matters more than optimizing it. Snowball clears small balances quickly, which reduces the number of payments you're juggling and can make a payoff plan easier to stick with — a plan you follow beats a cheaper plan you abandon.",
  },
  {
    q: "How much do extra payments really shorten payoff time?",
    a: "More than the dollar amount alone suggests, especially in the first year or two, because early payments on any debt are mostly interest. Extra dollars go almost entirely to principal, which compounds in reverse — cutting future interest charges along with the balance itself.",
  },
  {
    q: "Does this calculator account for changing interest rates or new charges?",
    a: "No — it projects a fixed payoff schedule based on the rates, balances, and payments you enter today. A variable-rate card, a promotional rate expiring, or new charges added to a balance will change your real payoff date; re-run the numbers whenever your terms change.",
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
  name: "Debt Payoff Calculator",
  url: `${SITE_URL}/resources/debt-payoff-calculator`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function DebtPayoffCalculatorPage() {
  return (
    <>
      <JsonLd data={resourceBreadcrumb("Debt Payoff Calculator", "debt-payoff-calculator")} />
      <JsonLd data={faqJsonLd} />
      <JsonLd data={webApplicationJsonLd} />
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

      {/* ── Snowball vs avalanche ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            Snowball or Avalanche? How to Pick
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            Once your minimum payments are covered, the debt avalanche and debt snowball methods
            answer the same question differently: which balance should extra money attack first?
          </p>
          <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed mb-6">
            <li>
              <strong>Debt avalanche</strong> sends every extra dollar to the highest-interest
              balance first, no matter how large it is. It is the mathematically cheapest order:
              the balance draining the most interest each month shrinks fastest, so less total
              interest accrues over the life of the payoff.
            </li>
            <li>
              <strong>Debt snowball</strong> sends extra dollars to the smallest balance first, no
              matter its rate. It typically costs a little more in interest than avalanche, but
              each payoff arrives sooner, which removes a line item and a monthly payment from the
              picture. That early win is a real behavioral advantage: plans that front-load quick
              payoffs tend to see people stick with them longer than plans that front-load the
              largest possible savings.
            </li>
          </ul>
          <p className="text-gray-600 leading-relaxed mb-4">
            Which one wins depends on what actually gets a plan to the finish line. If the rate gap
            between your balances is large, avalanche saves meaningfully more interest. If the gap
            is small, the psychological boost of snowball can cost almost nothing extra.
          </p>
          <p className="text-gray-600 leading-relaxed">
            Either way, extra payments compress payoff time faster than they shrink the balance,
            because early payments on any debt are mostly interest. More of each additional dollar
            goes straight to principal as the balance falls, which is why the calculator above
            shows the biggest jump in payoff date from the first extra dollars you add.
          </p>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Debt Payoff, Answered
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
