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
  { label: "Free Family Budget Starter Kit", href: "/free-budget-kit" },
  { label: "Coach Client Intake Template",   href: "/resources/coach-client-intake.pdf" },
  { label: "First Coaching Session Agenda",  href: "/resources/coach-first-session-agenda.pdf" },
  { label: "Compound vs Mint / YNAB / Monarch", href: "/resources/compound-vs-alternatives.pdf" },
  { label: "How to Price Your Coaching",     href: "/resources/coach-pricing-guide.pdf" },
  { label: "Debt Payoff Calculator",         href: "/resources/debt-payoff-calculator" },
  { label: "Rent vs. Buy Calculator",        href: "/resources/rent-vs-buy" },
  { label: "APR, APY & Loan Cost Calculator", href: "/resources/loan-calculators" },
  { label: "Investment Starter Guide",       href: "/resources/investment-starter-guide.pdf" },
  { label: "Retirement Checklist",           href: "/resources/retirement-readiness-checklist.pdf" },
  { label: "Credit Score Roadmap",           href: "/resources/credit-score-roadmap.pdf" },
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

export const EXTERNAL_LINKS = {
  convertkitFormId: process.env.NEXT_PUBLIC_CONVERTKIT_FORM_ID ?? "",
};

export const BRAND_COLORS = {
  green: "#085041",
  gold: "#EF9F27",
  cream: "#FAF8F4",
  black: "#1A1A18",
  white: "#FFFFFF",
  greenLight: "#F0F7F4",
} as const;
