import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import BudgetMethodQuiz from "@/components/calculators/BudgetMethodQuiz";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { toolBreadcrumb } from "../breadcrumb";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Budget Method Quiz — Find What Fits You",
  description:
    "Eight quick questions match how you actually handle money to a budgeting method — envelope, zero-based, 50/30/20, or pay yourself first. Free, no signup.",
  alternates: { canonical: "/tools/budget-method-quiz" },
  openGraph: {
    title: "Which Budgeting Method Fits You? Free Quiz | Make It Compound",
    description:
      "Budgets fail on fit, not discipline. Answer eight questions and get the budgeting method that matches how you actually think about money — plus your best first move.",
    url: `${SITE_URL}/tools/budget-method-quiz`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

/** The four possible results, for the on-page overview grid. */
const METHODS = [
  {
    name: "Envelope Budgeting",
    slug: "envelope",
    line: "Hard, visible limits per category — when an envelope is empty, spending stops.",
  },
  {
    name: "Zero-Based Budgeting",
    slug: "zero-based",
    line: "Every dollar of income gets an explicit job until nothing is left unassigned.",
  },
  {
    name: "50/30/20 Budget",
    slug: "50-30-20",
    line: "Three buckets — needs, wants, savings — at a simple fixed ratio. Guardrails, not line items.",
  },
  {
    name: "Pay Yourself First",
    slug: "pay-yourself-first",
    line: "Automate the savings transfer on payday; spend the rest guilt-free. No tracking.",
  },
];

const webApplicationJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Which Budgeting Method Actually Fits You?",
  url: `${SITE_URL}/tools/budget-method-quiz`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function BudgetMethodQuizPage() {
  return (
    <>
      <JsonLd data={toolBreadcrumb("Budget Method Quiz", "budget-method-quiz")} />
      <JsonLd data={webApplicationJsonLd} />
      <PageHero
        eyebrow="Free Quiz"
        headline="Which Budgeting Method Actually Fits You?"
        subtitle="Eight quick questions about how you really handle money — answered honestly, scored instantly, nothing saved or sent anywhere."
      />

      {/* ── Why fit matters (SEO copy above the fold of the quiz) ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            Budgets Fail on Fit, Not Discipline
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            When a budget collapses in week three, the usual diagnosis is &quot;I&apos;m bad with
            money.&quot; Far more often, the method was simply wrong for the person. A detail-lover
            handed a three-bucket rule feels blind; someone who hates spreadsheets handed a
            30-category zero-based plan quits from the paperwork; a card-swiper who never feels
            money leave won&apos;t be fixed by a percentage split they never look at.
          </p>
          <p className="text-gray-600 leading-relaxed mb-4">
            The four methods below solve the same problem — spend less than you earn, on purpose —
            with very different demands on your time, attention, and temperament. Envelope
            budgeting trades effort for control at the category level. Zero-based budgeting trades
            more effort for total precision. 50/30/20 trades precision for a plan you can run in
            ten minutes a month. Pay-yourself-first trades category visibility for pure automation.
            None of them is &quot;best.&quot; One of them is best <em>for you</em>.
          </p>
          <p className="text-gray-600 leading-relaxed">
            This quiz asks how you actually behave — what broke your past budgets, what you do
            with an unexpected $500, how much weekly attention you&apos;ll realistically give —
            and matches you to the method most likely to still be working in six months. It runs
            entirely in your browser: no email, no account, and your answers never leave the page.
          </p>
        </div>
      </section>

      {/* ── The quiz ── */}
      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <BudgetMethodQuiz />
        </div>
      </section>

      {/* ── The four methods at a glance ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            The Four Possible Results
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-8">
            Whatever the quiz says, you&apos;re the tiebreaker — read the one-line versions below,
            and if another method sounds more like you, trust that instinct. A method you chose is
            a method you&apos;ll defend. Each links to a full plain-English guide.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8">
            {METHODS.map((m) => (
              <Link
                key={m.slug}
                href={`/budgeting-methods/${m.slug}`}
                className="group bg-brand-cream rounded-2xl p-6 hover:shadow-md transition-shadow"
              >
                <p className="font-bold text-brand-black mb-1 group-hover:text-brand-green transition-colors">
                  {m.name}
                </p>
                <p className="text-sm text-gray-600 leading-relaxed">{m.line}</p>
              </Link>
            ))}
          </div>
          <p className="text-gray-600 leading-relaxed">
            Two honest caveats. First, this is a starting point, not a diagnosis — eight questions
            can read your tendencies, not your whole financial life. Second, the right answer can
            change: plenty of people start with a simple rule, then graduate to something stricter
            when a debt-payoff push or a savings goal calls for it. Switching methods isn&apos;t
            failure; budgeting with a method that fights you is just slower failure.
          </p>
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
              href="/tools/50-30-20-calculator"
              className="group bg-white rounded-2xl shadow-sm p-5 hover:shadow-md transition-shadow"
            >
              <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                50/30/20 Calculator
              </p>
              <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                Got 50/30/20? See your split in real dollars in ten seconds.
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
                Compare avalanche vs snowball on your actual balances.
              </p>
            </Link>
            <Link
              href="/budgeting-methods"
              className="group bg-white rounded-2xl shadow-sm p-5 hover:shadow-md transition-shadow"
            >
              <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                Budgeting Methods Guide
              </p>
              <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
                All the methods, explained in plain English.
              </p>
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            From result to routine
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Every Method in This Quiz Is Built Into Compound
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Envelope, zero-based, 50/30/20, pay-yourself-first — pick your result during setup and
            Compound runs it on your real transactions automatically. If it turns out to be the
            wrong fit, switch methods without starting over.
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
