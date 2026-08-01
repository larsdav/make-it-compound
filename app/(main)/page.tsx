import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import SectionHeading from "@/components/ui/SectionHeading";
import Accordion from "@/components/ui/Accordion";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_PLUS_MONTHLY_USD,
  TRIAL_DAYS,
  COACH_TIERS,
} from "./_home/pricing-constants";
import { COACH_SEAT_OVERAGE_USD } from "@/lib/coach/plans";
import { signupsEnabled } from "@/lib/signups";
import { PaddleScript } from "@/components/billing/PaddleScript";
import PaddleRetainScripts from "@/components/billing/PaddleRetainScripts";
import HubSpotChat from "@/components/marketing/HubSpotChat";
import { SITE_URL } from "@/lib/constants";
import { ORGANIZATION_JSONLD, PUBLISHER_JSONLD } from "@/lib/seo/organization";

export const metadata: Metadata = {
  title: {
    absolute: "Compound — the budgeting app built for financial coaches",
  },
  description:
    "Compound is the budgeting app built for financial coaches, advisors, and planners. Walk into every session already knowing where your client stands.",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    title: "Compound — the budgeting app for coaches",
    description:
      "Live, read-only view of every client's budget and transactions. Built for coaches, advisors, and financial planners.",
    url: SITE_URL,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

export const revalidate = 3600;

export default async function Home() {
  // Public Paddle client token + environment for Paddle Retain (payment
  // recovery). Read at render from runtime wrangler vars — same pattern as
  // signupsEnabled() below, which already reads process.env on this page.
  const paddleToken = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const paddleEnv: "sandbox" | "production" =
    (process.env.PADDLE_ENV ?? "sandbox") === "production" ? "production" : "sandbox";

  return (
    <>
      <HubSpotChat />
      <HeroSection />
      <SocialProofBar />
      <ProblemSection />
      <HowItWorksSection />
      {process.env.NEXT_PUBLIC_SHOW_TESTIMONIALS === "true" && <TestimonialsSection />}
      <FeatureSplitSection />
      <SecuritySection />
      <PricingSection />
      <FaqSection />
      <IndividualsSection />
      <FinalCtaSection />

      <JsonLd
        data={{
          "@context": "https://schema.org",
          ...ORGANIZATION_JSONLD,
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          name: "Compound",
          applicationCategory: "FinanceApplication",
          operatingSystem: "Web",
          url: SITE_URL,
          description:
            "Budgeting app built for financial coaches — live read-only client data, encrypted session notes, and client onboarding tools.",
          offers: {
            "@type": "Offer",
            price: String(COACH_TIERS[0]?.priceUsd ?? 79),
            priceCurrency: "USD",
            priceSpecification: {
              "@type": "UnitPriceSpecification",
              price: String(COACH_TIERS[0]?.priceUsd ?? 79),
              priceCurrency: "USD",
              billingDuration: "P1M",
            },
          },
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Make It Compound",
          url: SITE_URL,
          publisher: PUBLISHER_JSONLD,
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: FAQ_ITEMS.map((item) => ({
            "@type": "Question",
            name: item.question,
            acceptedAnswer: { "@type": "Answer", text: item.answer },
          })),
        }}
      />

      {/* Literal paddle.js + ProfitWell loader tags (moved out of the root
          layout 2026-07-07; moved to the END of the page 2026-08-01) — the
          homepage is the public page Paddle's Retain snippet checker greps,
          and PaddleScript reuses the window.Paddle global these set (no
          double load). Mounted LAST so the browser's preload scanner only
          discovers paddle.js after every above-the-fold resource is already
          queued; the checker greps the full response body for tag PRESENCE,
          not position, and PaddleScript's tag discovery is querySelector-
          based (order-independent). Both render no visible DOM — zero layout
          shift from the reorder. */}
      <PaddleRetainScripts />
      <PaddleScript token={paddleToken} environment={paddleEnv} />
    </>
  );
}

// ── 1. Hero ──────────────────────────────────────────────────────────────────

function HeroSection() {
  const launchingSoon = !signupsEnabled();
  return (
    <section className="bg-gradient-deep-evergreen text-paper overflow-hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 lg:py-28">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-16 items-center">
          <div>
            {launchingSoon && (
              <p className="inline-flex items-center gap-2 rounded-full bg-gold/15 border border-gold-light/30 px-3 py-1 text-xs font-semibold text-gold-light uppercase tracking-widest mb-4">
                <span className="h-1.5 w-1.5 rounded-full bg-gold-light" />
                Launching soon — sign-ups opening shortly
              </p>
            )}
            <p className="text-gold-light font-semibold text-sm uppercase tracking-widest mb-4">
              Compound · The Budgeting App for Financial Coaches
            </p>
            <h1 className="text-4xl lg:text-6xl font-bold leading-tight mb-6">
              Your Clients&apos; Real Numbers — Live, in One Dashboard.
            </h1>
            <p className="text-lg lg:text-xl text-white/90 leading-relaxed mb-10 max-w-xl">
              Compound is the budgeting app built for financial coaches,
              advisors, and planners. Walk into every session already knowing
              exactly where your client stands.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <Button href="/coaches/apply" variant="accent" size="lg">
                Apply as a Coach
              </Button>
              <Button href="/coaches/demo" variant="secondary" size="lg" className="!border-white/40 !text-white hover:!bg-white/10">
                See a Live Client Dashboard →
              </Button>
            </div>
            <p className="mt-4 text-xs text-white/50">Apply free · 34-day trial once approved · card required, no charge until it ends</p>
            <p className="mt-3 text-xs text-white/40">Every coach application reviewed by a human.</p>
          </div>

          <div className="relative">
            <div className="relative rounded-3xl overflow-hidden aspect-[16/10] bg-gradient-to-br from-white/10 to-white/5 border border-white/15 shadow-2xl">
              <Image
                src="/images/screenshot.png"
                alt="Compound coach dashboard"
                fill
                priority
                fetchPriority="high"
                sizes="(max-width: 1024px) 100vw, 50vw"
                className="object-cover opacity-70"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── 2. Social proof / infrastructure bar ────────────────────────────────────

function SocialProofBar() {
  // Small inline glyphs (same outline style/strokeWidth as SecuritySection's
  // icon below) so the trust bar reads as more than plain text at a glance.
  const items: { label: string; icon: React.ReactNode }[] = [
    {
      label: "Powered by Plaid",
      icon: (
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13.5 6.5l4 4a4 4 0 010 5.66l-1 1a4 4 0 01-5.66 0l-1-1M10.5 17.5l-4-4a4 4 0 010-5.66l1-1a4 4 0 015.66 0l1 1" />
        </svg>
      ),
    },
    {
      label: "Secured by Cloudflare",
      icon: (
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3c-3 0-7 1-7 4v6c0 4 4 7 7 8 3-1 7-4 7-8V7c0-3-4-4-7-4z" />
        </svg>
      ),
    },
    {
      label: "Bank-Level AES-256 Encryption",
      icon: (
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M6 11V7a6 6 0 1112 0v4M5 11h14a1 1 0 011 1v8a1 1 0 01-1 1H5a1 1 0 01-1-1v-8a1 1 0 011-1z" />
        </svg>
      ),
    },
    {
      label: "Read-Only Coach Access — Clients Always in Control",
      icon: (
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 14.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" />
        </svg>
      ),
    },
  ];
  return (
    <section className="bg-white border-b border-stone-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
          {items.map((item, i) => (
            <span key={item.label} className="flex items-center gap-3">
              <span className="flex items-center gap-1.5 text-sm font-medium text-gray-500 uppercase tracking-wide">
                <span className="text-brand-green/60" aria-hidden="true">{item.icon}</span>
                {item.label}
              </span>
              {i < items.length - 1 && <span className="text-stone-300 text-sm" aria-hidden="true">·</span>}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── 3. Problem ───────────────────────────────────────────────────────────────

function ProblemSection() {
  const cards = [
    {
      title: "The Spreadsheet Problem",
      body:  "Clients send a spreadsheet once. It goes stale before the next session. You're coaching off month-old data.",
    },
    {
      title: "The Self-Report Problem",
      body:  "Clients tell you they're budgeting. You have no way to verify, no way to course-correct between sessions.",
    },
    {
      title: "The Catch-Up Problem",
      body:  "Every session starts with 10 minutes of \"what happened since last time?\" instead of doing the actual work.",
    },
  ];
  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mb-14">
          <Heading level={1} as="h2">
            You Can&apos;t Coach What You Can&apos;t See.
          </Heading>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {cards.map(({ title, body }) => (
            <Card key={title} className="p-7">
              <h3 className="text-lg font-bold text-brand-black mb-3">{title}</h3>
              <p className="text-gray-600 leading-relaxed">{body}</p>
            </Card>
          ))}
        </div>
        <p className="mt-10 text-lg text-gray-700 leading-relaxed max-w-3xl">
          Compound gives you a live, read-only view of every client&apos;s
          budget and transactions — so every conversation starts with facts,
          not guesses.
        </p>
      </div>
    </section>
  );
}

// ── 4. How It Works ──────────────────────────────────────────────────────────

function HowItWorksSection() {
  const steps = [
    {
      number: "01",
      title: "Sign Up in Two Minutes",
      body:  "Tell us about your practice and agree to the Coach Agreement. Every application is reviewed before we grant access to client financial data — you'll hear back within 2 business days. No certification required.",
    },
    {
      number: "02",
      title: "Invite Your Clients",
      body:  "Send a single email. Your client sets up their Compound account in minutes, connects their bank securely via Plaid, and you're in. Sponsor their seat — included in your plan — and they never see a bill.",
    },
    {
      number: "03",
      title: "See Every Client's Live Data",
      body:  "Budgets, accounts, transactions, goals — all read-only, updated in real time. Add encrypted session notes only you can see.",
    },
  ];

  return (
    <section id="how-it-works" className="py-20 lg:py-28 bg-white scroll-mt-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="How Compound Works"
          title="Three Steps to a Smarter Coaching Practice."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-10">
          {steps.map(({ number, title, body }) => (
            <div key={number}>
              <div className="flex items-center gap-4 mb-5">
                <span className="text-4xl lg:text-6xl font-bold text-brand-green leading-none select-none">
                  {number}
                </span>
              </div>
              <Heading level={3} className="mb-2">{title}</Heading>
              <p className="text-gray-600 leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
        <p className="mt-12 max-w-3xl text-base text-gray-500 leading-relaxed border-l-4 border-brand-gold pl-5">
          Your subscription covers your own Compound app too — use the same
          tool your clients use, on your own money.
        </p>
      </div>
    </section>
  );
}

// ── 5. Testimonials ──────────────────────────────────────────────────────────
// Gated by NEXT_PUBLIC_SHOW_TESTIMONIALS=true (master flag). Real quotes come
// from D1 (growth WS-11): members submit at /app/share-your-story (linked from
// the Win-of-the-Week email), the admin approves at /admin/testimonials, and
// the section renders once there are 3+ approved — never placeholder copy.

async function TestimonialsSection() {
  let rows: Array<{ quote: string; display_name: string; context_label: string | null }> = [];
  try {
    const { getEnvAsync } = await import("@/lib/cf-context");
    const env = await getEnvAsync();
    const res = await env.DB_CORE
      .prepare(
        `SELECT quote, display_name, context_label FROM testimonials
         WHERE status = 'approved' ORDER BY reviewed_at DESC LIMIT 6`,
      )
      .all<{ quote: string; display_name: string; context_label: string | null }>();
    rows = res.results ?? [];
  } catch {
    // Build-time render / D1 blip — social proof is additive, never a 500.
  }
  if (rows.length < 3) return null;

  return (
    <section className="py-20 lg:py-28 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Members on Compound"
          title="What People Are Saying"
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-6">
          {rows.map(({ quote, display_name, context_label }) => (
            <Card key={display_name + quote.slice(0, 24)} className="p-7 flex flex-col gap-5">
              <p className="text-gray-700 leading-relaxed flex-1">&ldquo;{quote}&rdquo;</p>
              <div>
                <p className="font-semibold text-brand-black text-sm">{display_name}</p>
                <p className="text-xs text-gray-500">{context_label ?? "Compound member"}</p>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── 6. Feature split ─────────────────────────────────────────────────────────

const COACH_FEATURES_PRIMARY = new Set([
  "Live client dashboard — every client at a glance",
  "AI session brief — what changed since last time, before every call",
  "Encrypted session notes — coach-private by design",
]);

const CLIENT_FEATURES_PRIMARY = new Set([
  "Automatic bank sync via Plaid — checking, savings, cards, loans",
  "12-week cash-flow forecast with bill calendar",
  "Weekly Budget Health Score with AI-generated narrative",
]);

// Clustered under labeled sub-headings (2026-07-10 UI audit) so an 11- and a
// 9-item flat checkmark list each read as three digestible groups instead of
// a wall of bullets. Every original item is preserved — just grouped.
const coachFeatureGroups: { label: string; items: string[] }[] = [
  {
    label: "Live client data",
    items: [
      "Live client dashboard — every client at a glance",
      "Read-only access to budgets, accounts, transactions, and goals",
      "Book-of-business insights — net worth, savings rate, budget health",
    ],
  },
  {
    label: "Coaching workflow",
    items: [
      "Encrypted session notes — coach-private by design",
      "Action items, goal proposals & two-way client messaging",
      "Your methodology, their app — assign each client a budgeting method or build your own custom framework",
      "AI session brief — what changed since last time, before every call",
    ],
  },
  {
    label: "Reports & compliance",
    items: [
      "Compliance-ready PDF exports + bulk client outreach",
      "Client invitation system + your own public coach profile",
      "Full audit log — clients can see every access you make",
      "Your own Compound app included — no separate consumer subscription",
    ],
  },
];

const clientFeatureGroups: { label: string; items: string[] }[] = [
  {
    label: "Everyday budgeting",
    items: [
      "Automatic bank sync via Plaid — checking, savings, cards, loans",
      "AI-categorized transactions you can correct in one tap",
      "Snap receipts and keep them with the charge — on Plus, AI reads the line items to suggest the category or a split",
      "Six budgeting methods — envelope, zero-based, 50/30/20, pay-yourself-first, and more",
    ],
  },
  {
    label: "Planning & goals",
    items: [
      "12-week cash-flow forecast with bill calendar",
      "Sinking funds, debt payoff, and shared family goals",
      "Year-end tax category map for deductible spending",
    ],
  },
  {
    label: "Insights & security",
    items: [
      "Weekly Budget Health Score with AI-generated narrative",
      "Recurring subscription audit + anomaly alerts",
      "Bank-level encryption — keys never leave Cloudflare",
    ],
  },
];

function FeatureSplitSection() {

  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="The Whole Picture"
          title="One Platform. Two Sides of the Table."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 items-stretch">
          {/* Coach card first — primary audience */}
          <div className="p-8 lg:p-10 flex flex-col rounded-2xl shadow-sm bg-gradient-deep-evergreen text-paper">
            <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
              For Coaches
            </p>
            <h3 className="text-2xl font-bold mb-6 text-white">
              Coach a Full Book Without Ever Flying Blind
            </h3>
            <div className="space-y-5 mt-2 flex-1">
              {coachFeatureGroups.map((group) => (
                <div key={group.label}>
                  <p className="text-xs font-semibold text-gold-light/90 uppercase tracking-wider mb-2">
                    {group.label}
                  </p>
                  <ul className="space-y-3">
                    {group.items.map((f) => {
                      const isPrimary = COACH_FEATURES_PRIMARY.has(f);
                      return (
                        <li key={f} className={`flex items-start gap-3 ${isPrimary ? "text-white" : "text-white/75"}`}>
                          <span className={`mt-0.5 shrink-0 ${isPrimary ? "text-brand-gold" : "text-white/50"}`} aria-hidden="true">✓</span>
                          <span className={isPrimary ? "font-semibold" : ""}>{f}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
          <Card className="p-8 lg:p-10 flex flex-col">
            <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-2">For their clients</p>
            <Heading level={2} as="h3" className="mb-6">
              A Real Budgeting App — Not a Watered-Down Portal
            </Heading>
            <div className="space-y-5 mt-2 flex-1">
              {clientFeatureGroups.map((group) => (
                <div key={group.label}>
                  <p className="text-xs font-semibold text-brand-green/80 uppercase tracking-wider mb-2">
                    {group.label}
                  </p>
                  <ul className="space-y-3">
                    {group.items.map((f) => {
                      const isPrimary = CLIENT_FEATURES_PRIMARY.has(f);
                      return (
                        <li key={f} className={`flex items-start gap-3 ${isPrimary ? "text-gray-900" : "text-gray-600"}`}>
                          <span className={`mt-0.5 shrink-0 ${isPrimary ? "text-brand-green" : "text-gray-400"}`} aria-hidden="true">✓</span>
                          <span className={isPrimary ? "font-semibold" : ""}>
                            {f === "Six budgeting methods — envelope, zero-based, 50/30/20, pay-yourself-first, and more" ? (
                              <Link href="/budgeting-methods" className="underline decoration-dotted underline-offset-2 hover:text-brand-green">
                                {f}
                              </Link>
                            ) : (
                              f
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}

// ── 6. Security ──────────────────────────────────────────────────────────────

function SecuritySection() {
  const points = [
    {
      title: "Bank-Level Encryption",
      body:  "Plaid access tokens encrypted with AES-256-GCM before storage. Session notes encrypted at rest. Keys never leave Cloudflare.",
    },
    {
      title: "Read-Only by Design",
      body:  "Coaches can read a client's financial data but never move money or edit it. Collaboration tools like notes and goal proposals are additive — the client always owns their data and can revoke access in one click.",
    },
    {
      title: "Built on Trusted Infrastructure",
      body:  "Powered by Plaid for bank connections — the same technology trusted by Venmo, Robinhood, and thousands of other financial apps.",
    },
  ];

  return (
    <section className="py-20 lg:py-28 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Trust & Security"
          title="Your Clients' Data, Treated Like Your Own."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-8 lg:gap-10">
          {points.map(({ title, body }) => (
            <div key={title}>
              <div className="w-12 h-12 rounded-2xl bg-brand-gold/15 text-brand-gold flex items-center justify-center mb-5">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 12l2 2 4-4M12 3c-3 0-7 1-7 4v6c0 4 4 7 7 8 3-1 7-4 7-8V7c0-3-4-4-7-4z" />
                </svg>
              </div>
              <h3 className="text-lg font-bold text-brand-black mb-2">{title}</h3>
              <p className="text-gray-600 leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── 7. Pricing ───────────────────────────────────────────────────────────────

function PricingSection() {
  const tiers = COACH_TIERS;

  return (
    <section id="pricing" className="py-20 lg:py-28 bg-brand-cream scroll-mt-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Pricing"
          title="Coach Plans Built Around Your Client Load."
          goldAccent
        />

        <div className="mt-14 max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-6">
          {tiers.map((tier) => (
            <div
              key={tier.name}
              className={`p-8 flex flex-col rounded-2xl shadow-sm border-2 bg-white ${tier.featured ? "border-brand-green relative" : "border-stone-100"}`}
            >
              {tier.featured && (
                <span className="absolute -top-3 right-6 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
                  Most Popular
                </span>
              )}
              <Heading level={3} className="mb-1">{tier.name}</Heading>
              <p className="text-sm text-gray-500 mb-1">{tier.cap}</p>
              <p className="text-sm font-semibold text-brand-green mb-1">{tier.includedSponsoredSeats} sponsored client seats included</p>
              <p className="text-xs text-gray-400 mb-6">+${COACH_SEAT_OVERAGE_USD}/mo per extra seat</p>
              <p className="mb-2">
                <span className="text-5xl font-bold text-brand-black">${tier.priceUsd}</span>
                <span className="text-gray-500 text-sm ml-1">/ month</span>
              </p>
              <p className="text-xs text-gray-500 mb-6">{tier.description}</p>
              <Button href="/coaches/apply" variant={tier.featured ? "primary" : "secondary"} size="md" className="w-full mt-auto">
                Apply Now
              </Button>
            </div>
          ))}
        </div>

        <p className="mt-6 text-center text-xs text-gray-500">34-day free trial once approved · card required, no charge until it ends · cancel any time</p>

        <p className="mt-4 text-center text-sm text-gray-500 max-w-2xl mx-auto">
          Your subscription covers your own Compound app — no separate consumer
          plan needed — and includes <strong>sponsored client seats</strong>: your
          plan covers your clients&apos; app subscriptions, so they never see a bill.
          Need more? Extra seats are <strong>${COACH_SEAT_OVERAGE_USD}/mo</strong> each, or clients can
          subscribe themselves at <strong>${PRICE_MONTHLY_USD}/mo</strong> (or
          <strong> ${PRICE_ANNUAL_USD}/yr</strong>).
        </p>
      </div>
    </section>
  );
}

// ── Individuals (secondary — compact teaser just before the final CTA) ──────

function IndividualsSection() {
  // Spec (marketing-content-legal.md §home section order, item 9): the
  // secondary Individuals band is a single compact CTA linking out to the
  // full Base vs Plus comparison on /pricing — not a duplicated pricing grid
  // (this page already has the coach 3-card PricingSection above).
  return (
    <section className="py-12 lg:py-16 bg-stone-50 border-t border-stone-200">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">
          Not a Coach?
        </p>
        <Heading level={2} className="mb-3">
          Compound Works Solo Too.
        </Heading>
        <p className="text-sm text-gray-500 leading-relaxed mb-6">
          It&apos;s a serious budgeting app on its own — no coach required. Start a{" "}
          {TRIAL_DAYS}-day free trial, from ${PRICE_MONTHLY_USD}/mo (${PRICE_ANNUAL_USD}/yr), or
          ${PRICE_PLUS_MONTHLY_USD}/mo with AI, investing, FIRE planning, bill-tracking, and tax tools.
        </p>
        <Link
          href="/pricing"
          className="inline-block px-6 py-3 bg-white border-2 border-stone-200 text-brand-black rounded-xl font-semibold text-sm hover:bg-stone-100 transition-colors"
        >
          See Individual Pricing →
        </Link>
      </div>
    </section>
  );
}

// ── 9. FAQ ───────────────────────────────────────────────────────────────────

const FAQ_ITEMS = [
    {
      question: "Who is Compound for Coaches built for?",
      answer:
        "Financial coaches, advisors, planners, and anyone who runs a money-coaching practice with a book of clients. No certification required — apply at /coaches/apply and we’ll review your application within 2 business days.",
    },
    {
      question: "How is Compound different from YNAB, Monarch Money, or Mint?",
      answer:
        "YNAB and Monarch are built for individuals. There’s no coach dashboard, no session notes, no client invitation system, and no book-of-business view. Compound is the only budgeting platform built around the coach-client relationship as a first-class feature — not a bolt-on. Your clients get a full-featured budgeting app; you get live visibility into every account. If you just want a budgeting app for yourself, any of those tools will serve you. If you’re running a coaching practice, none of them will.",
    },
    {
      question: "What do my clients see vs. what I see?",
      answer:
        "Your clients see the full Compound app — budget, transactions, goals, accounts. You see the same data, read-only. They never see your session notes; you can never make changes to their data.",
    },
    {
      question: "Can my clients remove my access?",
      answer:
        "Yes, anytime — from their settings page. Every coach access is surfaced in their transparency log so trust stays mutual.",
    },
    {
      question: "How does client billing work?",
      answer:
        `Your coach plan covers the platform for you, including your own Compound app — and it includes sponsored client seats (10 on Starter, 30 on Growth, 50 on Pro). Sponsoring a client covers their Compound subscription, so they never see a bill. Beyond your included seats, extra seats are $${COACH_SEAT_OVERAGE_USD}/month each — or a client can subscribe on their own at $${PRICE_MONTHLY_USD}/month (or $${PRICE_ANNUAL_USD}/year).`,
    },
    {
      question: "What happens if a client cancels or I cancel?",
      answer:
        "If a client cancels, their Compound app pauses but their data stays safe. If you cancel your coach plan, you lose dashboard access but your clients keep everything — Compound is theirs, not yours. Clients you were sponsoring get a 14-day grace period to start their own subscription, and their data is never touched.",
    },
    {
      question: "Is client financial data secure?",
      answer:
        "Yes. Plaid access tokens are encrypted with AES-256-GCM. Session notes are encrypted at rest. Database queries are scoped per-user and only the customer, their connected coach, and platform admin can read their rows.",
    },
    {
      question: "Can I use Compound just for myself?",
      answer:
        `Yes. Compound is a complete budgeting app on its own — start a ${TRIAL_DAYS}-day free trial at $${PRICE_MONTHLY_USD}/month. The coach features are entirely separate.`,
    },
    {
      question: "Do I need a certification or credential?",
      answer:
        "No. There's no legal requirement for a financial coaching credential and we don't require one. Anyone running a coaching practice is welcome — we review every application to understand your practice before granting client data access.",
    },
];

function FaqSection() {
  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="FAQ"
          title="Questions We Get a Lot"
          goldAccent
        />
        <div className="mt-12 bg-white rounded-2xl shadow-sm px-6 lg:px-8">
          <Accordion items={FAQ_ITEMS} />
        </div>
      </div>
    </section>
  );
}

// ── 10. Final CTA ────────────────────────────────────────────────────────────

function FinalCtaSection() {
  return (
    <section className="bg-gradient-evergreen-to-deep py-20 lg:py-28 text-paper text-center">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
        <p className="text-gold-light font-semibold text-sm uppercase tracking-widest mb-4">
          Ready When You Are
        </p>
        <h2 className="text-4xl lg:text-5xl font-bold leading-tight mb-5">
          Stop Coaching from Spreadsheets.
        </h2>
        <p className="text-white/90 text-lg mb-10 leading-relaxed">
          Apply for Compound for Coaches and get live access to every client&apos;s budget — so every session starts with facts, not guesses.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button href="/coaches/apply" variant="accent" size="lg">
            Apply as a Coach
          </Button>
          <Button href="/signup" variant="ghost" size="lg" className="!text-white !border-white/30 hover:!bg-white/10">
            Try It as an Individual
          </Button>
        </div>
        <p className="mt-6 text-sm">
          <Link href="/login" className="text-gold-light hover:text-gold transition-colors">
            Already have an account? Sign in →
          </Link>
        </p>
      </div>
    </section>
  );
}