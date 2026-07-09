import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Free Budgeting Tools & Calculators",
  description:
    "Free interactive money tools: a 50/30/20 budget calculator, a debt payoff calculator comparing avalanche vs snowball, and a budget-method quiz. No signup.",
  alternates: { canonical: "/tools" },
  openGraph: {
    title: "Free Budgeting Tools & Calculators | Make It Compound",
    description:
      "Interactive money tools that run right in your browser — 50/30/20 calculator, debt payoff planner, and a quiz that finds your budgeting method. No signup, no email.",
    url: `${SITE_URL}/tools`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

/**
 * /tools — index for the free interactive tools cluster. Everything here is
 * deliberately frictionless: no email gate, no signup wall, all math runs
 * client-side and nothing entered is captured or stored. (The email-gated
 * lead magnets live on /resources and /coaches/toolkit instead.)
 */

interface ToolCard {
  href: string;
  title: string;
  blurb: string;
  cta: string;
  icon: React.ReactNode;
}

const TOOLS: ToolCard[] = [
  {
    href: "/tools/50-30-20-calculator",
    title: "50/30/20 Budget Calculator",
    blurb:
      "Enter your monthly take-home pay and instantly see the classic needs / wants / savings split in real dollars — plus an honest look at when the rule fits and when it doesn't.",
    cta: "Get your split",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M11 3.055A9.001 9.001 0 1020.945 13H11V3.055z"
        />
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M20.488 9H15V3.512A9.025 9.025 0 0120.488 9z"
        />
      </svg>
    ),
  },
  {
    href: "/resources/debt-payoff-calculator",
    title: "Debt Payoff Calculator",
    blurb:
      "List your debts — balance, APR, minimum payment — add what extra you can pay, and compare the avalanche and snowball methods side by side: payoff dates, total interest, and which to pick.",
    cta: "Plan your payoff",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z"
        />
      </svg>
    ),
  },
  {
    href: "/tools/budget-method-quiz",
    title: "Budget Method Quiz",
    blurb:
      "Eight quick questions that match how you actually handle money to one of four budgeting methods — envelope, zero-based, 50/30/20, or pay yourself first — with your best first move.",
    cta: "Find your method",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
];

const itemListJsonLd = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: "Free budgeting tools and calculators",
  itemListElement: TOOLS.map((t, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: t.title,
    url: `${SITE_URL}${t.href}`,
  })),
};

export default function ToolsIndexPage() {
  return (
    <>
      <JsonLd data={itemListJsonLd} />
      <PageHero
        eyebrow="Free Tools"
        headline="Budgeting Tools That Run Right Here, Right Now"
        subtitle="Three free interactive tools — no signup, no email, nothing saved. Everything runs in your browser, and the numbers you type never leave it."
      />

      {/* ── Tool cards ── */}
      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {TOOLS.map((t) => (
              <Link
                key={t.href}
                href={t.href}
                className="group bg-white rounded-2xl shadow-sm p-7 flex flex-col hover:shadow-md transition-shadow"
              >
                <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mb-5">
                  {t.icon}
                </div>
                <h2 className="text-lg font-bold text-brand-black mb-2 group-hover:text-brand-green transition-colors">
                  {t.title}
                </h2>
                <p className="text-sm text-gray-600 leading-relaxed flex-1">{t.blurb}</p>
                <span className="mt-5 text-sm font-semibold text-brand-green group-hover:text-brand-gold transition-colors">
                  {t.cta} →
                </span>
              </Link>
            ))}
          </div>

          <p className="mt-10 text-sm text-gray-600 leading-relaxed max-w-3xl">
            Looking for more? The{" "}
            <Link href="/resources" className="text-brand-green font-semibold underline hover:text-brand-gold">
              resources hub
            </Link>{" "}
            has additional free calculators — compound interest, rent vs. buy, and APR/APY loan
            cost — plus downloadable templates and guides. And if you want the concepts behind the
            quiz, the{" "}
            <Link href="/budgeting-methods" className="text-brand-green font-semibold underline hover:text-brand-gold">
              budgeting methods guide
            </Link>{" "}
            walks through each approach in plain English.
          </p>
        </div>
      </section>

      {/* ── Why these are free / no capture ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            No Email. No Account. No Catch.
          </Heading>
          <p className="text-gray-600 leading-relaxed mb-4">
            Most &quot;free&quot; financial calculators charge you an email address at the door.
            These don&apos;t. Every tool on this page is a plain web page with the math built in:
            you type numbers, your browser does the arithmetic, and nothing you enter is sent to
            us, stored, or used to follow you around the internet.
          </p>
          <p className="text-gray-600 leading-relaxed">
            The honest trade: if one of these tools helps you see your money more clearly, we
            think there&apos;s a fair chance you&apos;ll want the version that runs on your real
            transactions automatically — that&apos;s{" "}
            <Link href="/pricing" className="text-brand-green font-semibold underline hover:text-brand-gold">
              Compound
            </Link>
            , and it has a free trial. Either way, the tools stay free and ungated.
          </p>
        </div>
      </section>

      {/* ── Coach cross-link ── */}
      <section className="bg-brand-cream py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-10">
            <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-2">
              For financial coaches
            </p>
            <Heading level={3} className="mb-3">
              Coaching Clients Through These Numbers?
            </Heading>
            <p className="text-sm text-gray-600 leading-relaxed mb-5">
              The free Client Onboarding Kit packages this thinking for your practice: a
              20-question intake questionnaire, a 60-minute first-session agenda, and a
              printable version of the method-fit quiz you can run live in a session.
            </p>
            <Link
              href="/coaches/toolkit"
              className="inline-flex items-center justify-center bg-brand-green text-white font-bold px-6 py-3 rounded-2xl hover:bg-emerald-800 transition-colors text-sm"
            >
              Get the Coach Toolkit →
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Beyond the calculators
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Your Real Numbers, Without the Data Entry
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Calculators work on the numbers you remember. Compound connects to your accounts and
            works on the numbers you actually spend — budgets, debt payoff, and savings, updated
            automatically.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Try Compound Free
            </Link>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              See Pricing
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
