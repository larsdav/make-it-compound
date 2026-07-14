/**
 * Concept → blog-article map powering `<LearnMoreLink>` (components/ui/LearnMoreLink.tsx).
 *
 * Bridges in-app jargon (sinking funds, debt avalanche, envelope budgeting, …)
 * to the existing marketing blog so a user who doesn't recognize a term can
 * read the plain-language explainer without leaving a "what does this mean"
 * gap in the product UI.
 *
 * Built from the live Sanity post list (2026-07-14) — every entry here maps
 * to a REAL published slug. Only add a concept once a matching article
 * exists; do not invent slugs. Re-verify slugs against Sanity
 * (`*[_type=="post"]{title, "slug": slug.current}`) if this drifts.
 *
 * Methodology-neutral: link copy/titles here are the blog's own (public)
 * titles — never the trademarked "Plan Ahead Method" name (CLAUDE.md brand
 * rule), which does not appear in any of these.
 */

export interface LearnMoreEntry {
  /** Slug under /blog/<slug>. */
  slug: string;
  /** Article title, used for the link's accessible name. */
  title: string;
}

export const LEARN_MORE_MAP = {
  "sinking-funds": {
    slug: "sinking-funds-explained-for-beginners-how-to-stop-being-surprised-by-predictable-expenses",
    title: "Sinking Funds Explained for Beginners: How to Stop Being Surprised by Predictable Expenses",
  },
  "debt-avalanche": {
    slug: "debt-avalanche-vs-debt-snowball-which-strategy-will-set-you-free-faster",
    title: "Debt Avalanche vs. Debt Snowball: Which Strategy Will Set You Free Faster?",
  },
  "debt-snowball": {
    slug: "debt-avalanche-vs-debt-snowball-which-strategy-will-set-you-free-faster",
    title: "Debt Avalanche vs. Debt Snowball: Which Strategy Will Set You Free Faster?",
  },
  "emergency-fund": {
    slug: "how-to-build-emergency-fund-paycheck-to-paycheck",
    title: "How to Build an Emergency Fund When You're Living Paycheck to Paycheck",
  },
  "zero-based": {
    slug: "zero-based-budget-example-for-a-family",
    title: "Zero-Based Budget Example for a Family of 4 (Real Numbers, Real Life)",
  },
  // No dedicated envelope-budgeting article exists yet; "popular-budgeting-methods"
  // covers envelope budgeting in depth (section 1) alongside 50/30/20,
  // zero-based, and pay-yourself-first — the best available match.
  envelope: {
    slug: "popular-budgeting-methods",
    title: "The 5 Most Popular Budgeting Methods (And How to Know Which One Is Right for You)",
  },
  "budget-methods": {
    slug: "popular-budgeting-methods",
    title: "The 5 Most Popular Budgeting Methods (And How to Know Which One Is Right for You)",
  },
  "couple-budgeting": {
    slug: "how-to-budget-as-a-couple-without-arguing-about-money",
    title: "How to Budget as a Couple Without Arguing About Money",
  },
} as const satisfies Record<string, LearnMoreEntry>;

export type LearnMoreConcept = keyof typeof LEARN_MORE_MAP;
