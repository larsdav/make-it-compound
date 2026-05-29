import type { Metadata } from "next";
import Link from "next/link";
import Accordion from "@/components/ui/Accordion";
import { SITE_URL } from "@/lib/constants";
import { RetirementCalculatorClient } from "./RetirementCalculatorClient";

export const metadata: Metadata = {
  title: "Retirement projection calculator — see what your funds could be worth",
  description:
    "Free retirement calculator. Enter the funds and shares you own (VTSAX, VOO, FXAIX, and more) and see a 10-, 20-, and 30-year projection with historical volatility bands. No signup required.",
  alternates: { canonical: "/tools/retirement-calculator" },
  openGraph: {
    title: "Retirement projection calculator",
    description:
      "Free 10/20/30-year retirement projection. Type your funds and see what they could be worth.",
    url: `${SITE_URL}/tools/retirement-calculator`,
    type: "website",
  },
};

const FAQ = [
  {
    question: "How is the projection calculated?",
    answer:
      "We start with your current position (shares × latest price), apply each fund's trailing 10-year compound annual growth rate (CAGR), and project that forward. The shaded range uses the fund's 10-year annualised standard deviation, scaled by the square root of the horizon — so the band widens with time the way real returns do.",
  },
  {
    question: "Are these returns guaranteed?",
    answer:
      "No. Past performance is not a guarantee of future returns. The projection assumes the fund continues to behave like it has for the last decade, with no new contributions, no withdrawals, no rebalancing, and no tax drag. Real life is messier.",
  },
  {
    question: "Where does the fund data come from?",
    answer:
      "Daily prices and the trailing 10-year return + volatility figures are pulled from public market data and cached. If your symbol isn't in our cache yet, the calculator can't project it — sign up for a free Compound account and we'll fetch it the moment you add it as a holding.",
  },
  {
    question: "Why no contribution schedule?",
    answer:
      "The simple version of the calculator only models what you already hold. If you want to layer in monthly contributions, annual raises, and a real retirement date, that lives inside Compound — sign up to get the full planner.",
  },
  {
    question: "Is my data saved anywhere?",
    answer:
      "Not on our servers. Your inputs stay in your browser and in the page URL so you can bookmark or share a projection. To save it permanently, sign up for a free Compound account.",
  },
  {
    question: "Does this work for individual stocks, not just funds?",
    answer:
      "Yes — any symbol we have cached. That said, single-stock projections are far less reliable than index-fund projections because a single company's future return rarely tracks its past. Diversified funds are the safer input.",
  },
  {
    question: "What's a reasonable expected return for a retirement portfolio?",
    answer:
      "For US-stock-heavy index funds (VTSAX, VOO, FXAIX, SWPPX), the trailing-10-year CAGR has typically been in the 9–13% range, with annualised volatility around 15–18%. Bond-heavy or international portfolios are usually lower on both axes. The calculator pulls the actual numbers per fund — you don't have to guess.",
  },
  {
    question: "How do I save this projection?",
    answer:
      "Bookmark the page — your inputs are encoded in the URL. To save permanently and add new contributions over time, create a free Compound account.",
  },
];

const POPULAR_SYMBOLS = ["VTSAX", "VOO", "FXAIX", "SWPPX", "VTI", "SPY", "QQQ", "VXUS"];

export default function RetirementCalculatorPage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Retirement projection calculator",
    url: `${SITE_URL}/tools/retirement-calculator`,
    applicationCategory: "FinanceApplication",
    operatingSystem: "Any",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    description:
      "Free retirement projection calculator using fund-specific 10-year CAGR and volatility. Anonymous, no signup required.",
  };

  return (
    <div className="bg-stone-50 dark:bg-gray-950">
      <script
        type="application/ld+json"
        suppressHydrationWarning
        // JSON-LD for rich-result indexing. Static, no user input.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <section className="max-w-3xl mx-auto px-4 sm:px-6 pt-16 pb-8 text-center">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">
          Free retirement tool
        </p>
        <h1 className="text-3xl sm:text-5xl font-bold text-brand-black dark:text-white tracking-tight">
          What could your funds be worth at retirement?
        </h1>
        <p className="mt-4 text-base sm:text-lg text-slate-600 dark:text-slate-300">
          Enter the funds and shares you own. We&apos;ll project what they could grow to over the next 10, 20, and 30 years
          using each fund&apos;s actual historical return and volatility. No signup, no save — just the numbers.
        </p>
      </section>

      <section className="max-w-3xl mx-auto px-4 sm:px-6 pb-8">
        <RetirementCalculatorClient popularSymbols={POPULAR_SYMBOLS} />
      </section>

      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-brand-green text-white rounded-2xl p-6 sm:p-8 text-center">
          <h2 className="text-xl sm:text-2xl font-bold">Want to save this and track it over time?</h2>
          <p className="mt-2 text-sm sm:text-base text-white/90">
            Compound saves your holdings, auto-syncs prices, and adds your real contribution history so the projection
            reflects what&apos;s actually happening — not just what you typed in today.
          </p>
          <Link
            href="/signup"
            className="mt-5 inline-flex items-center gap-2 px-6 py-3 bg-white text-brand-green font-bold rounded-xl hover:bg-white/90"
          >
            Try Compound free for 14 days
          </Link>
        </div>
      </section>

      <section className="max-w-3xl mx-auto px-4 sm:px-6 pb-16">
        <h2 className="text-2xl font-bold text-brand-black dark:text-white mb-4">Common questions</h2>
        <Accordion items={FAQ} />
      </section>
    </div>
  );
}
