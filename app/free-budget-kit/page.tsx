import type { Metadata } from "next";
import Link from "next/link";
import LeadMagnetForm from "@/components/forms/LeadMagnetForm";

export const metadata: Metadata = {
  title: "Free Family Budget Starter Kit",
  description:
    "Download the free Family Budget Starter Kit — zero-based budget template, debt payoff planner, and savings tracker. Built for middle-income families. Instant access, no credit card.",
  openGraph: {
    title: "Free Family Budget Starter Kit | Make It Compound",
    description:
      "Take control of your money this weekend. Get the zero-based budget template, debt planner, and savings tracker — 100% free.",
  },
};

const included = [
  "Zero-based budget template (Google Sheets + Excel)",
  "Monthly expense tracker with automatic category totals",
  "Debt payoff planner — avalanche and snowball methods",
  "Emergency fund savings goal tracker",
  "Step-by-step setup guide (no spreadsheet experience needed)",
];

export default function FreeBudgetKit() {
  return (
    <div className="min-h-screen flex flex-col bg-brand-cream">

      {/* ── Top bar ── */}
      <div className="bg-brand-green py-4 px-4 text-center">
        <Link
          href="/"
          className="text-lg font-bold text-white tracking-tight hover:text-brand-gold transition-colors"
        >
          Make It <span className="text-brand-gold">Compound</span>
        </Link>
      </div>

      {/* ── Hero ── */}
      <section className="bg-brand-green text-white pt-16 pb-24 lg:pt-20 lg:pb-32 px-4">
        <div className="max-w-3xl mx-auto text-center">
          <span className="inline-block bg-brand-gold text-brand-black text-xs font-bold px-4 py-1.5 rounded-full uppercase tracking-wider mb-6">
            Free Download
          </span>
          <h1 className="text-4xl lg:text-6xl font-bold leading-tight mb-5 tracking-tight">
            The Family Budget Starter Kit
          </h1>
          <p className="text-white/75 text-lg lg:text-xl leading-relaxed max-w-2xl mx-auto">
            Everything you need to take control of your money in one weekend —
            zero-based budget template, debt planner, and savings tracker,
            all built for real families with real incomes.
          </p>
        </div>
      </section>

      {/* ── Main content card ── */}
      <section className="flex-1 px-4 -mt-12 pb-16">
        <div className="max-w-5xl mx-auto">
          <div className="bg-white rounded-3xl shadow-lg overflow-hidden grid grid-cols-1 md:grid-cols-2">

            {/* Left — what's included + form */}
            <div className="p-8 lg:p-12">

              {/* Social proof */}
              <div className="flex items-center gap-2 mb-8">
                <div className="flex -space-x-2">
                  {["S", "M", "J", "T"].map((initial) => (
                    <div
                      key={initial}
                      className="w-8 h-8 rounded-full bg-brand-green-light text-brand-green text-xs font-bold flex items-center justify-center ring-2 ring-white"
                    >
                      {initial}
                    </div>
                  ))}
                </div>
                <p className="text-sm text-slate-600">
                  <span className="font-semibold text-brand-black">500+ families</span>{" "}
                  have already downloaded this
                </p>
              </div>

              {/* What's included */}
              <h2 className="text-lg font-bold text-brand-black mb-4">
                What&apos;s inside:
              </h2>
              <ul className="space-y-3 mb-10">
                {included.map((item) => (
                  <li key={item} className="flex items-start gap-3">
                    <svg
                      className="w-5 h-5 text-brand-gold shrink-0 mt-0.5"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2.5}
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                    <span className="text-slate-700 text-sm leading-relaxed">{item}</span>
                  </li>
                ))}
              </ul>

              {/* ConvertKit form
                  To activate: replace LeadMagnetForm with your ConvertKit embed.
                  In ConvertKit → Forms → Inline Form → Embed → HTML.
                  The form fires a GA4 "lead_magnet_download" event on submit.
              */}
              <LeadMagnetForm />

              <p className="text-xs text-slate-400 mt-4 leading-relaxed">
                No spam, ever. Unsubscribe any time. By signing up you agree to
                receive emails from Make It Compound.
              </p>
            </div>

            {/* Right — mockup preview */}
            <div className="bg-brand-green-light p-8 lg:p-12 flex flex-col items-center justify-center gap-6">
              {/* Kit mockup placeholder */}
              <div className="w-full max-w-xs">
                <div className="bg-white rounded-2xl shadow-md p-6 mb-4 relative">
                  <div className="absolute -top-3 -right-3 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
                    FREE
                  </div>
                  <div className="w-8 h-1 bg-brand-gold rounded-full mb-3" />
                  <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-2">
                    Make It Compound
                  </p>
                  <p className="text-sm font-bold text-brand-black leading-snug mb-4">
                    Family Budget Starter Kit
                  </p>
                  {/* Fake spreadsheet rows */}
                  <div className="space-y-1.5">
                    {["Housing", "Groceries", "Transportation", "Savings", "Investing"].map(
                      (row, i) => (
                        <div key={row} className="flex items-center gap-2">
                          <div className="h-2 rounded-full bg-brand-green-light flex-1" />
                          <div
                            className="h-2 rounded-full bg-brand-gold/40"
                            style={{ width: `${40 - i * 5}%` }}
                          />
                        </div>
                      )
                    )}
                  </div>
                </div>

                {/* Two smaller stacked cards to suggest multiple files */}
                <div className="grid grid-cols-2 gap-3">
                  {["Debt Planner", "Savings Tracker"].map((label) => (
                    <div key={label} className="bg-white rounded-xl shadow-sm p-4">
                      <div className="w-4 h-0.5 bg-brand-gold rounded-full mb-2" />
                      <p className="text-xs font-semibold text-brand-black leading-snug">{label}</p>
                      <div className="mt-2 space-y-1">
                        <div className="h-1.5 rounded-full bg-brand-green-light" />
                        <div className="h-1.5 rounded-full bg-brand-green-light w-3/4" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <p className="text-brand-green text-xs font-medium text-center">
                Instant download · Works in Google Sheets &amp; Excel
              </p>
            </div>

          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="bg-white border-t border-stone-100 py-6 px-4">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
          <p>© {new Date().getFullYear()} Make It Compound. All rights reserved.</p>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            {[
              { label: "Privacy Policy", href: "/privacy" },
              { label: "Terms & Conditions", href: "/terms" },
              { label: "Cookie Policy", href: "/cookies" },
              { label: "Disclaimer", href: "/disclaimer" },
            ].map(({ label, href }) => (
              <Link
                key={href}
                href={href}
                className="hover:text-brand-green transition-colors"
              >
                {label}
              </Link>
            ))}
          </div>
        </div>
      </footer>

    </div>
  );
}
