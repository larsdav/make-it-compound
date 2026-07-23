import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import RentVsBuyCalculator from "@/components/calculators/RentVsBuyCalculator";
import JsonLd from "@/components/seo/JsonLd";
import RelatedTools from "../RelatedTools";
import { resourceBreadcrumb } from "../breadcrumb";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Rent vs. Buy Calculator",
  description:
    "Most online rent-vs-buy calculators lie by leaving out maintenance, opportunity cost, and selling costs. This one doesn't. Run your numbers in 60 seconds.",
  alternates: { canonical: "/resources/rent-vs-buy" },
  openGraph: {
    title: "Rent vs. Buy — The Honest Calculator | Make It Compound",
    description:
      "Compare 30 years of renting vs. buying with property tax, maintenance, closing costs, appreciation, and the opportunity cost of your down payment all in.",
    url: `${SITE_URL}/resources/rent-vs-buy`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

// Visible FAQ below mirrors this exactly — JSON-LD must match on-page content.
const FAQ = [
  {
    q: "How long do I need to stay in a home for buying to make sense?",
    a: "There's no universal number, but most of the math shifts toward buying somewhere between years 5 and 7 — long enough for accumulated equity and appreciation to outweigh the round-trip cost of closing costs on both ends. Sell sooner than that and renting is often the cheaper path.",
  },
  {
    q: "Does this calculator include the opportunity cost of my down payment?",
    a: "Yes. Money tied up in a down payment and closing costs isn't earning a market return elsewhere, so the calculator credits the renting scenario with what that same money could have earned invested — it's one of the factors most calculators quietly leave out.",
  },
  {
    q: "What if home prices or rent grow faster or slower than I expect?",
    a: "The result is only as good as the appreciation and rent-growth assumptions you enter, since neither is knowable in advance. Try a low, moderate, and high growth scenario for each to see how sensitive your answer is, rather than trusting a single projection.",
  },
  {
    q: "Is renting ever the better financial choice, even long-term?",
    a: "It can be, especially in high-price, high-property-tax markets or for anyone likely to move within a few years. Renting also avoids maintenance costs and ties up less cash — the calculator exists because the honest answer depends on your numbers, not a rule of thumb.",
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
  name: "Rent vs. Buy — The Honest Version",
  url: `${SITE_URL}/resources/rent-vs-buy`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function RentVsBuyPage() {
  return (
    <>
      <JsonLd data={resourceBreadcrumb("Rent vs. Buy Calculator", "rent-vs-buy")} />
      <JsonLd data={faqJsonLd} />
      <JsonLd data={webApplicationJsonLd} />
      <PageHero
        eyebrow="Free Tool"
        headline="Rent vs. Buy — The Honest Version"
        subtitle="Most online calculators lie by leaving out maintenance, closing costs, and what your down payment could have earned invested. This one accounts for all of it."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <RentVsBuyCalculator />
          <p className="mt-8 text-xs text-gray-500 leading-relaxed">
            <strong className="text-gray-600">Disclaimer:</strong> This calculator is provided for
            educational and informational purposes only and produces estimates based on the figures and
            assumptions you enter, including future home appreciation and investment returns that are
            not guaranteed. Actual results depend on market conditions, taxes, and terms specific to
            your situation. Nothing here constitutes financial, investment, tax, or legal advice.
            Consult a qualified professional before making financial decisions. See our{" "}
            <Link href="/disclaimer" className="underline hover:text-brand-green">
              full disclaimer
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── Why most calculators lie ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            Why the Answer Matters More Than the Headline
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            &ldquo;Buying always wins over renting&rdquo; is a half-truth that has cost middle-income
            families a lot of money. The honest math depends on five inputs most calculators
            quietly omit:
          </p>
          <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed mb-6">
            <li><strong>Maintenance & repairs.</strong> Roofs, water heaters, HVAC. Plan for 1% of home value per year.</li>
            <li><strong>Closing costs.</strong> 3% in, 6% out. That&apos;s a 9% round-trip toll.</li>
            <li><strong>Opportunity cost of the down payment.</strong> $45K parked in equity isn&apos;t earning 7% in an index fund.</li>
            <li><strong>Property tax & insurance.</strong> Half of every monthly payment in some states.</li>
            <li><strong>Time horizon.</strong> If you sell before year 5–7, transaction costs usually swamp appreciation.</li>
          </ul>
          <p className="text-gray-600 leading-relaxed">
            Run your real numbers above. Then compare the &ldquo;net cost&rdquo; lines —
            whichever ends lower is the option that built more wealth for the same monthly spend.
          </p>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Rent vs. Buy, Answered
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
      <RelatedTools current="rent-vs-buy" />

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Bigger than a calculator
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            See Your Full Financial Picture in Compound
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Track every dollar, see how much you&apos;re paying in interest each year, and project
            your cash flow 12 weeks out. Free for {TRIAL_DAYS} days — no card required.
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
