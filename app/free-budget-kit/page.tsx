import type { Metadata } from "next";
import Link from "next/link";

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
          <div className="bg-white rounded-3xl shadow-lg overflow-hidden grid grid-cols-1 lg:grid-cols-2">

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
                What's inside:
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
                  To activate: replace this form with your ConvertKit embed.
                  In ConvertKit → Forms → Inline Form → Embed → HTML.
                  Set NEXT_PUBLIC_CONVERTKIT_FORM_ID in your env vars.
              */}
              <form className="space-y-3">
                <div>
                  <label
                    htmlFor="first-name"
                    className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
                  >
                    First name
                  </label>
                  <input
                    id="first-name"
                    name="first_name"
                    type="text"
                    placeholder="Sarah"
                    autoComplete="given-name"
                    className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
                  />
                </div>
                <div>
                  <label
                    htmlFor="email"
                    className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
                  >
                    Email address
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    placeholder="sarah@example.com"
                    autoComplete="email"
                    className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm"
                >
                  Send Me the Kit →
                </button>
              </form>

              <p className="text-xs text-slate-400 mt-4 leading-relaxed">
                No spam, ever. Unsubscribe any time. By signing up you agree to
                receive emails from Make It Compound.
              </p>
            </div>

            {/* Right — mockup preview */}
            <div className="bg-brand-green-light lg:p-12 p-8 flex flex-col items-center justify-center gap-6">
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
      <footer className="bg-white border-t border-stone-100 py-6 px-4 text-center">
        <div className="flex flex-col sm:flex-row items-center justify-center gap-4 text-xs text-slate-400">
          <Link href="/" className="hover:text-brand-green transition-colors">
            © {new Date().getFullYear()} Make It Compound
          </Link>
          <span className="hidden sm:inline">·</span>
          <Link href="/about" className="hover:text-brand-green transition-colors">
            About
          </Link>
          <span className="hidden sm:inline">·</span>
          <Link href="/work-with-me" className="hover:text-brand-green transition-colors">
            Work With Me
          </Link>
          <span className="hidden sm:inline">·</span>
          <span>Your information is safe. We never sell or share your data.</span>
        </div>
      </footer>

    </div>
  );
}
