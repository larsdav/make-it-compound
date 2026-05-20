import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Badge from "@/components/ui/Badge";

export const metadata: Metadata = {
  alternates: { canonical: "/resources" },
  title: "Free Resources",
  description:
    "Free financial tools for families — budget templates, debt payoff calculator, investment starter guide, retirement checklist, and more. Download everything for free.",
};

// ─── Data ────────────────────────────────────────────────────────────────────

const kitIncludes = [
  "Zero-based budget template (Google Sheets + Excel)",
  "Monthly expense tracker with automatic totals",
  "Debt payoff planner — avalanche and snowball methods",
  "Emergency fund savings goal tracker",
];

const resources = [
  {
    title: "Debt Payoff Calculator",
    desc: "Enter your balances, interest rates, and monthly payments — see exactly when you'll be debt-free and how much interest you'll save with Snowball or Avalanche.",
    type: "Free Tool",
    format: "Interactive Calculator",
    tag: "Debt Payoff",
    tagVariant: "default" as const,
    href: "/resources/debt-payoff-calculator",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
      </svg>
    ),
  },
  {
    title: "Rent vs. Buy Calculator",
    desc: "Most online calculators leave out maintenance, closing costs, and the opportunity cost of your down payment. This one accounts for all of it across a 30-year horizon.",
    type: "Free Tool",
    format: "Interactive Calculator",
    tag: "Housing",
    tagVariant: "gold" as const,
    href: "/resources/rent-vs-buy",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
      </svg>
    ),
  },
  {
    title: "APR, APY & Cost of Debt",
    desc: "Calculate your true borrowing cost after fees, see how compounding grows savings, and find the full price tag of any loan — mortgage, auto, or credit card.",
    type: "Free Tool",
    format: "Interactive Calculator",
    tag: "Borrowing",
    tagVariant: "green" as const,
    href: "/resources/loan-calculators",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    title: "Investment Starter Guide",
    desc: "A step-by-step guide to opening your first investment account, choosing index funds, and setting up automatic contributions.",
    type: "Free Guide",
    format: "PDF",
    tag: "Investing",
    tagVariant: "green" as const,
    href: "/resources/investment-starter-guide.pdf",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
  {
    title: "Retirement Readiness Checklist",
    desc: "Run through this 15-point checklist to find out if you're on track — and get a clear list of what to do next.",
    type: "Free Checklist",
    format: "PDF",
    tag: "Retirement",
    tagVariant: "default" as const,
    href: "/resources/retirement-readiness-checklist.pdf",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    title: "Credit Score Improvement Roadmap",
    desc: "A 90-day action plan to boost your credit score — step by step, week by week, with explanations for each move.",
    type: "Free Roadmap",
    format: "PDF",
    tag: "Credit",
    tagVariant: "gold" as const,
    href: "/resources/credit-score-roadmap.pdf",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
      </svg>
    ),
  },
];

// ─── Page ────────────────────────────────────────────────────────────────────

export default function Resources() {
  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Resources"
        headline="Free Tools to Start Your Financial Journey"
        subtitle="Calculators, guides, templates, and videos — everything you need to take action, completely free."
      />

      {/* ── Featured lead magnet ── */}
      <section className="bg-brand-green py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-14 items-center">

            {/* Copy + form */}
            <div>
              <span className="inline-block bg-brand-gold text-brand-black text-xs font-bold px-4 py-1.5 rounded-full uppercase tracking-wider mb-5">
                Featured Free Download
              </span>
              <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
                The Family Budget Starter Kit
              </h2>
              <p className="text-white/75 leading-relaxed mb-6">
                The exact framework we use to help families take control of their money — all in one free download.
              </p>
              <ul className="space-y-2.5 mb-8">
                {kitIncludes.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-sm text-white/80">
                    <svg className="w-4 h-4 text-brand-gold shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                    </svg>
                    {item}
                  </li>
                ))}
              </ul>

              <Link
                href="/free-budget-kit"
                className="inline-flex items-center gap-2 bg-brand-gold text-brand-black font-bold px-7 py-4 rounded-xl hover:bg-amber-400 transition-colors text-sm"
              >
                Download Free Kit →
              </Link>
              <p className="text-white/40 text-xs mt-3">No spam. Unsubscribe any time.</p>
            </div>

            {/* Mockup */}
            <div className="flex items-center justify-center">
              <div className="w-full max-w-sm">
                <div className="bg-white rounded-2xl shadow-xl p-7 relative">
                  <div className="absolute -top-3 -right-3 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full shadow">
                    FREE
                  </div>
                  <div className="w-8 h-1 bg-brand-gold rounded-full mb-4" />
                  <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-1">
                    Make It Compound
                  </p>
                  <p className="text-base font-bold text-brand-black leading-snug mb-5">
                    Family Budget Starter Kit
                  </p>
                  <div className="space-y-2">
                    {["Housing", "Groceries", "Transportation", "Savings", "Investing"].map(
                      (row, i) => (
                        <div key={row} className="flex items-center gap-2">
                          <span className="text-xs text-slate-400 w-24 shrink-0">{row}</span>
                          <div className="h-2 rounded-full bg-brand-green-light flex-1" />
                          <div
                            className="h-2 rounded-full bg-brand-gold/50 shrink-0"
                            style={{ width: `${44 - i * 6}px` }}
                          />
                        </div>
                      )
                    )}
                  </div>
                </div>
                <p className="text-white/40 text-xs text-center mt-4">
                  Instant download · Works in Google Sheets &amp; Excel
                </p>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* ── Free resources grid ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-12">
            <SectionHeading
              eyebrow="Free Downloads"
              title="More Tools & Guides"
              subtitle="A growing library of calculators, templates, and guides — all free, all practical, all built for real families."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {resources.map(({ title, desc, type, format, tag, tagVariant, href, icon }) => (
              <div key={title} className="bg-white rounded-2xl shadow-sm p-6 flex flex-col">
                <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mb-4 shrink-0">
                  {icon}
                </div>
                <div className="flex items-center justify-between mb-3">
                  <Badge variant={tagVariant}>{tag}</Badge>
                  <span className="text-xs text-slate-400">{format}</span>
                </div>
                <h3 className="font-bold text-brand-black mb-2 leading-snug text-sm">{title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed flex-1 mb-5">{desc}</p>
                <a
                  href={href ?? "#"}
                  target={href && href.endsWith(".pdf") ? "_blank" : undefined}
                  rel={href && href.endsWith(".pdf") ? "noopener noreferrer" : undefined}
                  className="block bg-brand-green text-white px-4 py-2.5 rounded-xl text-sm font-semibold text-center hover:bg-emerald-800 transition-colors"
                >
                  {type} — Get It Free
                </a>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Watch & Learn ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-12">
            <SectionHeading
              eyebrow="YouTube"
              title="Watch & Learn"
              subtitle="Free financial education — new videos every week on budgeting, debt, investing, and building real wealth."
              goldAccent
            />
          </div>

          <div className="bg-brand-black rounded-3xl p-10 lg:p-14 flex flex-col lg:flex-row items-center gap-10 text-center lg:text-left">
            <div className="shrink-0 w-20 h-20 rounded-2xl bg-red-600 flex items-center justify-center">
              <svg className="w-10 h-10 text-white" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
              </svg>
            </div>
            <div className="flex-1">
              <h3 className="text-2xl lg:text-3xl font-bold text-white mb-3 leading-snug">
                Free Financial Education on YouTube
              </h3>
              <p className="text-white/70 leading-relaxed mb-8 max-w-lg mx-auto lg:mx-0">
                Subscribe for weekly videos on budgeting, paying off debt, investing basics, and building wealth on a real family income.
              </p>
              <div className="flex flex-col sm:flex-row gap-4 justify-center lg:justify-start">
                <a
                  href={
                    process.env.NEXT_PUBLIC_YOUTUBE_CHANNEL_ID
                      ? `https://youtube.com/channel/${process.env.NEXT_PUBLIC_YOUTUBE_CHANNEL_ID}`
                      : "https://youtube.com/@makeitcompound"
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 bg-red-600 text-white font-bold px-6 py-3 rounded-xl hover:bg-red-700 transition-colors text-sm"
                >
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                  </svg>
                  Subscribe on YouTube
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Lead magnet band ── */}
      <section className="bg-brand-green py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Start for free
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Get the Family Budget Starter Kit
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-10">
            The exact framework I use with coaching clients — zero-based budget template, expense tracker, debt payoff planner, and savings goal tracker. Free.
          </p>
          <Link
            href="/free-budget-kit"
            className="inline-block bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-amber-400 transition-colors text-sm"
          >
            Download Free Kit →
          </Link>
          <p className="text-white/40 text-xs mt-4">
            Instant download · No credit card required
          </p>
        </div>
      </section>
    </>
  );
}
