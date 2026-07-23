import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import CompoundInterestCalculator from "@/components/calculators/CompoundInterestCalculator";
import JsonLd from "@/components/seo/JsonLd";
import RelatedTools from "../RelatedTools";
import { resourceBreadcrumb } from "../breadcrumb";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Compound Interest Calculator",
  description:
    "Free compound interest calculator with monthly contributions — see your balance year by year and the crossover year growth overtakes your deposits.",
  alternates: { canonical: "/resources/compound-interest-calculator" },
  openGraph: {
    title: "Compound Interest Calculator | Make It Compound",
    description:
      "Project your money's growth with monthly contributions, any rate, up to 60 years — and find the year compounding starts out-earning your paycheck.",
    url: `${SITE_URL}/resources/compound-interest-calculator`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

// Visible FAQ below mirrors this exactly — JSON-LD must match on-page content.
const FAQ = [
  {
    q: "What is compound interest?",
    a: "Compound interest is interest earned on both your original money and the interest it has already earned. Each period's growth gets added to the balance, so the next period's growth is calculated on a bigger number — which is why balances curve upward over time instead of growing in a straight line.",
  },
  {
    q: "What annual return should I assume?",
    a: "There's no guaranteed number. A diversified stock portfolio has historically averaged around 7–10% per year over long periods (before inflation), high-yield savings accounts currently pay around 4%, and checking accounts pay close to zero. The most useful way to use the calculator is to compare scenarios, not to predict a single future.",
  },
  {
    q: "How is compound interest calculated?",
    a: "The classic formula is A = P(1 + r/n)^(nt): P is your starting amount, r the annual rate, n how many times per year interest compounds, and t the years. This calculator runs that math month by month and also adds your monthly contribution at the end of each month, which the one-line formula can't capture.",
  },
  {
    q: "Does compounding frequency matter much?",
    a: "Less than most people expect. At the same nominal rate, daily compounding beats monthly by a fraction of a percent per year, and monthly beats annual by a similar sliver. The levers that actually move the result are time in the market, your contribution rate, and the return itself.",
  },
  {
    q: "Does this calculator include taxes or inflation?",
    a: "No — results are nominal, pre-tax estimates with no fees. Taxes depend on the account type (a 401(k), IRA, or taxable brokerage all differ), and inflation reduces what a future balance buys. Treat the output as a comparison tool, not a promise.",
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
  name: "Compound Interest Calculator",
  url: `${SITE_URL}/resources/compound-interest-calculator`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function CompoundInterestCalculatorPage() {
  return (
    <>
      <JsonLd data={resourceBreadcrumb("Compound Interest Calculator", "compound-interest-calculator")} />
      <JsonLd data={faqJsonLd} />
      <JsonLd data={webApplicationJsonLd} />
      <PageHero
        eyebrow="Free Tool"
        headline="Compound Interest Calculator"
        subtitle="See what time and steady contributions actually do to money — including the year your growth starts out-earning your paycheck. It's the math this company is named after."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <CompoundInterestCalculator />
          <p className="mt-8 text-xs text-gray-500 leading-relaxed">
            <strong className="text-gray-600">Disclaimer:</strong> This calculator is provided for
            educational and informational purposes only and produces estimates based on the figures
            and assumptions you enter, including investment returns that are not guaranteed. It does
            not account for taxes, fees, or inflation. Nothing here constitutes financial,
            investment, tax, or legal advice. Consult a qualified professional before making
            financial decisions. See our{" "}
            <Link href="/disclaimer" className="underline hover:text-brand-green">
              full disclaimer
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── The three levers ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            The Three Levers (and Which One Actually Matters)
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            Every compound-growth projection comes down to three inputs: how much you add, what it
            earns, and how long you leave it alone. They are not equally powerful:
          </p>
          <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed mb-6">
            <li>
              <strong>Time is the heavyweight.</strong> Ten extra years usually beats a higher
              return or bigger contributions, because the curve is steepest at the end. Starting
              small today beats starting big later.
            </li>
            <li>
              <strong>Contributions are the workhorse.</strong> In the early years, almost all of
              your balance is money you put in. That&apos;s not a failure — it&apos;s the setup.
              Consistency is what gives compounding something to compound.
            </li>
            <li>
              <strong>Rate matters most at the extremes.</strong> The real cost isn&apos;t 7% vs 8%
              — it&apos;s money sitting at 0.45% in checking when it could be earning something.
              Use the &ldquo;parked differently&rdquo; comparison above to see that gap in dollars.
            </li>
          </ul>
          <p className="text-gray-600 leading-relaxed">
            Watch for the highlighted <strong>crossover year</strong> in the table — the year your
            money starts earning more than you contribute. Everything before it is you building the
            engine; everything after it is the engine running.
          </p>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Compound Interest, Answered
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
      <RelatedTools current="compound-interest-calculator" />

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            This is hypothetical — your money is real
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            See Your Actual Money Compound
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, watch your real net worth and savings rate grow, and get a
            budget that funds the contributions this calculator assumes. Free for {TRIAL_DAYS} days
            — no card required.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Start Free Trial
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
