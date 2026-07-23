import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import FiftyThirtyTwentyCalculator from "@/components/calculators/FiftyThirtyTwentyCalculator";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { toolBreadcrumb } from "../breadcrumb";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "50/30/20 Budget Calculator — Free Tool",
  description:
    "Enter your monthly take-home pay and instantly see your 50/30/20 split — needs, wants, and savings in real dollars — plus how to tell if the rule fits you.",
  alternates: { canonical: "/tools/50-30-20-calculator" },
  openGraph: {
    title: "Free 50/30/20 Budget Calculator | Make It Compound",
    description:
      "Turn your take-home pay into a needs / wants / savings plan in seconds. Free, no signup, and honest about where the 50/30/20 rule breaks down.",
    url: `${SITE_URL}/tools/50-30-20-calculator`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

// Visible FAQ below mirrors this exactly — JSON-LD must match on-page content.
const FAQ = [
  {
    q: "Should I use gross or take-home income for the 50/30/20 rule?",
    a: "Take-home — the amount that actually lands in your account after taxes and payroll deductions. One nuance: if retirement contributions or health premiums already come out of your paycheck, they've effectively been budgeted for you. Count pre-tax retirement contributions toward your 20% savings bucket rather than treating them as gone.",
  },
  {
    q: "What counts as a need versus a want?",
    a: "A need is a cost you can't pause without real hardship: housing, groceries, utilities, insurance, basic transportation, and minimum debt payments. A want is anything you could cut for a month without endangering your home, health, or credit — dining out, streaming, hobbies, upgrades. The honest test: if losing your income tomorrow would make you cancel it immediately, it was a want.",
  },
  {
    q: "Do debt payments count as needs or savings?",
    a: "Both, split by purpose. Minimum payments are needs — missing them damages your credit and adds fees. Every dollar you pay beyond the minimums belongs in the 20% bucket, because extra principal payments build your net worth exactly the way saving does.",
  },
  {
    q: "What if my needs are more than 50% of my income?",
    a: "That's common in high-rent cities and on lower incomes, and it doesn't mean you've failed — it means the ratio is describing your situation, not judging it. Keep the framework but adjust the split (say 60/20/20 or 70/20/10), and treat getting the needs share down over time — through rent changes, insurance shopping, or income growth — as the long-term goal.",
  },
  {
    q: "Is saving 20% of my income enough?",
    a: "It depends on your age, goals, and what you've already saved — 20% is a strong general-purpose baseline, not a guarantee. Starting retirement saving late, catching up after debt, or targeting early retirement can all call for more. The rule's real value is making saving a fixed, automatic line instead of whatever happens to be left over.",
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
  name: "50/30/20 Budget Calculator",
  url: `${SITE_URL}/tools/50-30-20-calculator`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function FiftyThirtyTwentyCalculatorPage() {
  return (
    <>
      <JsonLd data={toolBreadcrumb("50/30/20 Budget Calculator", "50-30-20-calculator")} />
      <JsonLd data={faqJsonLd} />
      <JsonLd data={webApplicationJsonLd} />
      <PageHero
        eyebrow="Free Tool"
        headline="50/30/20 Budget Calculator"
        subtitle="Enter your monthly take-home pay and see the classic needs / wants / savings split in real dollars — instantly, right here in your browser."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <FiftyThirtyTwentyCalculator />
          <p className="mt-8 text-xs text-gray-500 leading-relaxed">
            <strong className="text-gray-600">Disclaimer:</strong> This calculator is provided for
            educational and informational purposes only and produces estimates based on the figures
            you enter. It does not constitute financial, investment, tax, or legal advice. Consult
            a qualified professional before making financial decisions. See our{" "}
            <Link href="/disclaimer" className="underline hover:text-brand-green">
              full disclaimer
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── How the rule works ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            How the 50/30/20 Rule Works
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            The 50/30/20 rule — popularized by Elizabeth Warren and Amelia Warren Tyagi in their
            book <em>All Your Worth</em> — divides your after-tax income into three buckets
            instead of thirty categories:
          </p>
          <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed mb-6">
            <li>
              <strong>50% to needs</strong> — the bills you can&apos;t skip: housing, groceries,
              utilities, insurance, basic transportation, and minimum debt payments.
            </li>
            <li>
              <strong>30% to wants</strong> — everything that makes life enjoyable but could be
              paused without real hardship: restaurants, travel, subscriptions, hobbies.
            </li>
            <li>
              <strong>20% to savings and extra debt payments</strong> — your emergency fund,
              retirement, investing, and every dollar you send at debt beyond the minimums.
            </li>
          </ul>
          <p className="text-gray-600 leading-relaxed mb-4">
            The power of the rule is what it leaves out. You don&apos;t itemize groceries against
            a grocery line or agonize over which category a coffee belongs to — you keep three
            running totals, and a monthly check-in takes ten minutes. For a lot of people, that
            simplicity is the difference between a budget that survives past February and one
            that doesn&apos;t.
          </p>
          <p className="text-gray-600 leading-relaxed">
            It fits best when your income is fairly regular and your goal is stability: you want
            confidence that saving is happening and spending isn&apos;t drifting, without turning
            your finances into a part-time job.
          </p>
        </div>
      </section>

      {/* ── Where it breaks down ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            Where 50/30/20 Breaks Down
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            An honest calculator page should tell you when its rule doesn&apos;t apply. Three
            situations where 50/30/20 fights you:
          </p>
          <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed mb-6">
            <li>
              <strong>High-cost cities and lower incomes.</strong> When rent alone eats 40% of
              take-home pay, a 50% needs cap is arithmetic fiction. Adjust the ratio (60/20/20 is
              a common landing spot) rather than abandoning the framework.
            </li>
            <li>
              <strong>Aggressive debt payoff.</strong> If you&apos;re attacking high-interest debt
              hard, a fixed 30% wants allocation is generous to the point of slowing you down. A
              zero-based budget — where every dollar gets an explicit job — gives debt payoff the
              precision it rewards.
            </li>
            <li>
              <strong>Overspending in specific categories.</strong> Three big buckets can hide a
              very specific leak. If the problem is &quot;we spend too much on food delivery,&quot;
              envelope budgeting&apos;s hard per-category limits will catch what a 30% wants
              bucket won&apos;t.
            </li>
          </ul>
          <p className="text-gray-600 leading-relaxed">
            Not sure which approach fits how you actually handle money? Take the free{" "}
            <Link
              href="/tools/budget-method-quiz"
              className="text-brand-green font-semibold underline hover:text-brand-gold"
            >
              budget method quiz
            </Link>{" "}
            — eight questions, no signup — or read the full{" "}
            <Link
              href="/budgeting-methods/50-30-20"
              className="text-brand-green font-semibold underline hover:text-brand-gold"
            >
              50/30/20 guide
            </Link>
            .
          </p>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            The 50/30/20 Rule, Answered
          </Heading>
          <div className="space-y-6">
            {FAQ.map(({ q, a }) => (
              <div key={q} className="bg-brand-cream rounded-2xl p-6">
                <h3 className="font-bold text-brand-black mb-2">{q}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Related tools ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-6">
            Related free tools
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Link
              href="/tools/budget-method-quiz"
              className="group bg-white rounded-2xl shadow-sm p-5 hover:shadow-md transition-shadow"
            >
              <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                Budget Method Quiz
              </p>
              <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                Eight questions to find whether 50/30/20 — or another method — fits you.
              </p>
            </Link>
            <Link
              href="/resources/debt-payoff-calculator"
              className="group bg-white rounded-2xl shadow-sm p-5 hover:shadow-md transition-shadow"
            >
              <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                Debt Payoff Calculator
              </p>
              <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                Point your 20% bucket at debt — compare avalanche vs snowball.
              </p>
            </Link>
            <Link
              href="/resources/compound-interest-calculator"
              className="group bg-white rounded-2xl shadow-sm p-5 hover:shadow-md transition-shadow"
            >
              <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                Compound Interest Calculator
              </p>
              <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                See what that 20% savings bucket grows into over the years.
              </p>
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Make it automatic
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Stop Estimating. Start Measuring.
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            This calculator splits the income you typed in. Compound does it automatically with
            your real transactions — sorting actual spending into needs, wants, and savings so
            you can see how your month is really tracking against the plan.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Try Compound Free
            </Link>
            <Link
              href="/tools"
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
