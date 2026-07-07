import Link from "next/link";

/**
 * Shared "Related tools" band for the calculator pages. Renders the OTHER
 * calculators (everything except `current`) plus a link back to the resources
 * hub, with keyword-rich anchor text. Centralising this builds a complete,
 * bidirectional internal-link cluster across the three tools — the strongest
 * on-page signal that they're a topical group.
 */

export type ToolSlug =
  | "debt-payoff-calculator"
  | "rent-vs-buy"
  | "loan-calculators"
  | "compound-interest-calculator";

interface Tool {
  slug: ToolSlug;
  title: string;
  blurb: string;
  icon: React.ReactNode;
}

const TOOLS: Tool[] = [
  {
    slug: "debt-payoff-calculator",
    title: "Debt Payoff Calculator",
    blurb: "Compare Snowball vs Avalanche — see exactly when you'll be debt-free.",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
      </svg>
    ),
  },
  {
    slug: "rent-vs-buy",
    title: "Rent vs. Buy Calculator",
    blurb: "The honest version — maintenance, closing costs, and opportunity cost all in.",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
      </svg>
    ),
  },
  {
    slug: "loan-calculators",
    title: "APR, APY & Loan Cost Calculators",
    blurb: "Your true after-fees borrowing cost, how compounding grows savings, and any loan's full price.",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    slug: "compound-interest-calculator",
    title: "Compound Interest Calculator",
    blurb: "See what time and steady contributions do — and the year growth overtakes your deposits.",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
];

const HubCard = (
  <Link
    href="/resources"
    className="group bg-brand-cream rounded-2xl p-5 flex items-start gap-4 hover:shadow-md transition-shadow"
  >
    <div className="w-10 h-10 rounded-xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 6h16M4 10h16M4 14h8m-8 4h4" />
      </svg>
    </div>
    <div>
      <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
        All Free Resources
      </p>
      <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">
        Calculators, templates, guides, and checklists — all free.
      </p>
    </div>
  </Link>
);

export default function RelatedTools({ current }: { current: ToolSlug }) {
  const others = TOOLS.filter((t) => t.slug !== current);

  return (
    <section className="bg-white py-16 lg:py-20">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-6">Related free tools</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {others.map((t) => (
            <Link
              key={t.slug}
              href={`/resources/${t.slug}`}
              className="group bg-brand-cream rounded-2xl p-5 flex items-start gap-4 hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 rounded-xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                {t.icon}
              </div>
              <div>
                <p className="font-bold text-brand-black text-sm group-hover:text-brand-green transition-colors">
                  {t.title}
                </p>
                <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">{t.blurb}</p>
              </div>
            </Link>
          ))}
          {HubCard}
        </div>
      </div>
    </section>
  );
}
