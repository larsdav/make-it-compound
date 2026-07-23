import { brand } from "@/lib/brand";

export const SITE_NAME = "Make It Compound";

export const INVITE_TTL_DAYS = 14;
export const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
export const SITE_TAGLINE = "The budgeting app built for financial coaches.";

// Coach-first nav. The home page is now the primary coach pitch, so
// /for-coaches is a secondary deep-dive. Individuals reach pricing/signup
// via the secondary path on home + the /pricing page.
export const NAV_LINKS = [
  { label: "For Coaches", href: "/for-coaches" },
  { label: "Pricing",     href: "/pricing" },
  { label: "Blog",        href: "/blog" },
  { label: "About",       href: "/about" },
];

export const FOOTER_RESOURCE_LINKS = [
  { label: "Coach Client Intake Template",   href: "/resources/coach-client-intake.pdf" },
  { label: "First Coaching Session Agenda",  href: "/resources/coach-first-session-agenda.pdf" },
  // Repointed from the static PDF to the indexable comparison hub (WS-3) —
  // the PDF stays downloadable from /compare.
  { label: "Compound vs Mint / YNAB / Monarch", href: "/compare" },
  { label: "How to Price Your Coaching",     href: "/resources/coach-pricing-guide.pdf" },
  { label: "Debt Payoff Calculator",         href: "/resources/debt-payoff-calculator" },
  { label: "Rent vs. Buy Calculator",        href: "/resources/rent-vs-buy" },
  { label: "APR, APY & Loan Cost Calculator", href: "/resources/loan-calculators" },
  { label: "Compound Interest Calculator",   href: "/resources/compound-interest-calculator" },
  { label: "50/30/20 Budget Calculator",     href: "/tools/50-30-20-calculator" },
  { label: "Budget Method Quiz",             href: "/tools/budget-method-quiz" },
  { label: "Investment Starter Guide",       href: "/resources/investment-starter-guide.pdf" },
  { label: "Retirement Checklist",           href: "/resources/retirement-readiness-checklist.pdf" },
  { label: "Credit Score Roadmap",           href: "/resources/credit-score-roadmap.pdf" },
  { label: "Find a Financial Coach",         href: "/coaches" },
];

export const SOCIAL_LINKS = {
  youtube: process.env.NEXT_PUBLIC_YOUTUBE_CHANNEL_ID
    ? `https://youtube.com/channel/${process.env.NEXT_PUBLIC_YOUTUBE_CHANNEL_ID}`
    : process.env.NEXT_PUBLIC_YOUTUBE_URL ?? "",
  instagram: process.env.NEXT_PUBLIC_INSTAGRAM_URL ?? "https://www.instagram.com/makeitcompound/",
  facebook: process.env.NEXT_PUBLIC_FACEBOOK_URL ?? "https://www.facebook.com/groups/1545069240470835",
  linkedin: process.env.NEXT_PUBLIC_LINKEDIN_URL ?? "",
  tiktok: process.env.NEXT_PUBLIC_TIKTOK_URL ?? "",
} as const;

/** Legacy color aliases — values come from the canonical brand token file.
 *  Prefer importing from lib/brand.ts directly in new code. */
export const BRAND_COLORS = {
  green: brand.evergreen,
  gold: brand.gold,
  cream: brand.paper,
  black: brand.ink,
  white: brand.white,
  greenLight: brand.offwhite,
} as const;
