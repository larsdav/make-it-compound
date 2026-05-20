export const SITE_NAME = "Make It Compound";

export const INVITE_TTL_DAYS = 14;
export const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
export const SITE_TAGLINE = "Turning everyday dollars into lasting wealth.";

// Top nav. Order goes app-first (Compound is the product) then brand/content
// pages. "How It Works" anchors to the home-page section; "Pricing" goes to
// the dedicated page.
// "Coaching" → /work-with-me is consumer-facing ("get a coach to help me").
// "For Coaches" → /for-coaches is B2B ("become a coach on the platform").
// Kept apart in the order so the two distinct audiences read clearly.
export const NAV_LINKS = [
  { label: "Pricing",     href: "/pricing" },
  { label: "Coaching",    href: "/work-with-me" },
  { label: "Blog",        href: "/blog" },
  { label: "About",       href: "/about" },
  { label: "For Coaches", href: "/for-coaches" },
];

export const FOOTER_RESOURCE_LINKS = [
  { label: "Free Family Budget Starter Kit", href: "/free-budget-kit" },
  { label: "Budget Template", href: "/resources/Make_It_Compound_Family_Budget.xlsx" },
  { label: "Debt Payoff Calculator", href: "/resources/debt-payoff-calculator" },
  { label: "Rent vs. Buy Calculator", href: "/resources/rent-vs-buy" },
  { label: "APR, APY & Loan Cost Calculator", href: "/resources/loan-calculators" },
  { label: "Investment Starter Guide", href: "/resources/investment-starter-guide.pdf" },
  { label: "Retirement Checklist", href: "/resources/retirement-readiness-checklist.pdf" },
  { label: "Credit Score Roadmap", href: "/resources/credit-score-roadmap.pdf" },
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
  calendly: process.env.NEXT_PUBLIC_CALENDLY_URL ?? "#",
  teachable: process.env.NEXT_PUBLIC_TEACHABLE_URL ?? "#",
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
