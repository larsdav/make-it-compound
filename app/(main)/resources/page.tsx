import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Badge from "@/components/ui/Badge";

export const metadata: Metadata = {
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
    desc: "Enter your balances, interest rates, and monthly payments — see exactly when you'll be debt-free and how much interest you'll save.",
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

// Replace videoId values with real YouTube video IDs when ready.
// Format: youtube.com/watch?v=VIDEO_ID or youtu.be/VIDEO_ID
const videos = [
  {
    videoId: "dQw4w9WgXcQ", // placeholder — replace with real ID
    title: "How to Build Your First Zero-Based Budget",
    desc: "A complete walkthrough of the exact budgeting method that helped 200+ families stop living paycheck to paycheck.",
    duration: "12 min",
  },
  {
    videoId: "dQw4w9WgXcQ", // placeholder — replace with real ID
    title: "The Debt Avalanche vs Snowball: Which One is Right For You?",
    desc: "We break down both methods with real numbers so you can pick the strategy that fits your personality and situation.",
    duration: "9 min",
  },
  {
    videoId: "dQw4w9WgXcQ", // placeholder — replace with real ID
    title: "Investing 101: How to Start With Just $50/Month",
    desc: "You don't need thousands to get started. Here's the exact first step every first-time investor should take.",
    duration: "15 min",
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

              {/* Inline email capture — replace with ConvertKit embed when ready */}
              <form className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  name="first_name"
                  placeholder="First name"
                  autoComplete="given-name"
                  className="flex-1 min-w-0 px-4 py-3 rounded-xl text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-gold"
                />
                <input
                  type="email"
                  name="email"
                  placeholder="Email address"
                  autoComplete="email"
                  className="flex-1 min-w-0 px-4 py-3 rounded-xl text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-gold"
                />
                <button
                  type="submit"
                  className="shrink-0 bg-brand-gold text-brand-black font-bold px-6 py-3 rounded-xl hover:bg-amber-400 transition-colors text-sm whitespace-nowrap"
                >
                  Download Free Kit
                </button>
              </form>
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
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
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 mb-12">
            <SectionHeading
              eyebrow="YouTube"
              title="Watch & Learn"
              subtitle="Free financial education — new videos every week."
              align="left"
              goldAccent
            />
            <a
              href={`https://youtube.com/channel/${process.env.NEXT_PUBLIC_YOUTUBE_CHANNEL_ID ?? ""}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-green font-semibold text-sm hover:text-brand-gold transition-colors whitespace-nowrap"
            >
              View all videos →
            </a>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {videos.map(({ videoId, title, desc, duration }) => (
              <div key={title} className="flex flex-col">
                {/* Video embed */}
                <div className="relative aspect-video rounded-2xl overflow-hidden shadow-sm mb-4 bg-brand-black">
                  <iframe
                    src={`https://www.youtube-nocookie.com/embed/${videoId}`}
                    title={title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    loading="lazy"
                    className="absolute inset-0 w-full h-full"
                  />
                </div>
                {/* Meta */}
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-brand-black text-sm leading-snug mb-1">{title}</h3>
                    <p className="text-xs text-slate-500 leading-relaxed">{desc}</p>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-slate-400 bg-slate-100 px-2 py-1 rounded-lg mt-0.5">
                    {duration}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Email signup band ── */}
      <section className="bg-brand-green py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Stay in the loop
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Get Weekly Money Tips — Free
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-10">
            Join 5,000+ families getting practical financial guidance straight to their inbox every week. No jargon, no spam — just clear steps you can take today.
          </p>

          {/*
            ConvertKit embed goes here.
            In ConvertKit → Forms → select your form → Embed → HTML.
            Replace the form below with the embed script or paste the inline form HTML.
            Set NEXT_PUBLIC_CONVERTKIT_FORM_ID in your .env.local.
          */}
          <form className="flex flex-col sm:flex-row gap-3 max-w-lg mx-auto">
            <input
              type="email"
              name="email"
              placeholder="Enter your email address"
              autoComplete="email"
              className="flex-1 min-w-0 px-5 py-3.5 rounded-2xl text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-gold"
            />
            <button
              type="submit"
              className="shrink-0 bg-brand-gold text-brand-black font-bold px-7 py-3.5 rounded-2xl hover:bg-amber-400 transition-colors text-sm"
            >
              Subscribe Free
            </button>
          </form>
          <p className="text-white/40 text-xs mt-4">
            No spam. Unsubscribe any time. Join 5,000+ families.
          </p>
        </div>
      </section>
    </>
  );
}
