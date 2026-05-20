import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import SectionHeading from "@/components/ui/SectionHeading";
import Accordion from "@/components/ui/Accordion";
import JsonLd from "@/components/seo/JsonLd";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_PCT,
  TRIAL_DAYS,
} from "./_home/pricing-constants";

export const metadata: Metadata = {
  title: {
    absolute: "Compound by Make It Compound | Budgeting app + financial coaching",
  },
  description:
    "Compound is the budgeting app from Make It Compound. Track every dollar, build a real budget, and (optionally) connect with a financial coach. 14-day free trial.",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    title: "Compound — Budgeting + coaching for real families",
    description:
      "Track every dollar and (optionally) connect with a financial coach who can actually see your numbers. 14 days free, no credit card required.",
  },
};

export const revalidate = 3600;

export default async function Home() {
  return (
    <>
      <HeroSection />
      <SocialProofBar />
      <ProblemSection />
      <HowItWorksSection />
      <FeatureSplitSection />
      <SecuritySection />
      <PricingSection />
      <TestimonialsSection />
      <FaqSection />
      <FinalCtaSection />

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Organization",
          name: "Make It Compound",
          url: "https://makeitcompound.com",
          description:
            "Compound is a budgeting app with optional financial coaching, from Make It Compound.",
          founder: { "@type": "Person", name: "David Larsen" },
          sameAs: [
            "https://youtube.com/makeitcompound",
            "https://instagram.com/makeitcompound",
          ],
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          name: "Compound",
          applicationCategory: "FinanceApplication",
          operatingSystem: "Web",
          url: "https://makeitcompound.com/app",
          description:
            "Personal budgeting app with built-in optional financial coach connection.",
          offers: {
            "@type": "Offer",
            price: String(PRICE_MONTHLY_USD),
            priceCurrency: "USD",
            priceSpecification: {
              "@type": "UnitPriceSpecification",
              price: String(PRICE_MONTHLY_USD),
              priceCurrency: "USD",
              billingDuration: "P1M",
            },
          },
        }}
      />
    </>
  );
}

// ── 1. Hero ──────────────────────────────────────────────────────────────────

function HeroSection() {
  return (
    <section className="bg-brand-green text-white overflow-hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 lg:py-28">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-16 items-center">
          <div>
            <p className="text-brand-gold font-semibold text-sm uppercase tracking-widest mb-4">
              Compound · by Make It Compound
            </p>
            <h1 className="text-4xl lg:text-6xl font-bold leading-tight mb-6">
              The budgeting app built for real families — with a real coach in your corner.
            </h1>
            <p className="text-lg lg:text-xl text-white/80 leading-relaxed mb-10 max-w-xl">
              Compound gives you the tools to track every dollar and the coaching to
              know what to do with them — without the intimidating price tag of a
              financial advisor.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <Button href="/signup" variant="primary" size="lg">
                Try Compound Free
              </Button>
              <Button href="/book" variant="ghost" size="lg" className="!text-white !border-white/30 hover:!bg-white/10">
                Book a Call
              </Button>
            </div>
          </div>

          {/* [PLACEHOLDER: app screenshot] — swap for a real Compound dashboard
              screenshot before launch. Keep aspect ratio close to 16:10 so the
              column doesn't shift. */}
          <div className="relative">
            <div className="relative rounded-3xl overflow-hidden aspect-[16/10] bg-gradient-to-br from-white/10 to-white/5 border border-white/15 shadow-2xl">
              <Image
                src="/images/screenshot.png"
                alt="Compound dashboard screenshot"
                fill
                priority
                sizes="(max-width: 1024px) 100vw, 50vw"
                className="object-cover opacity-70"
              />
              <div className="absolute inset-0 flex items-end p-6">
                <span className="bg-black/40 backdrop-blur-sm text-white/90 text-xs font-mono px-3 py-1.5 rounded-full">
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── 2. Social proof bar ──────────────────────────────────────────────────────

function SocialProofBar() {
  const items = [
    `${TRIAL_DAYS}-day free trial`,
    "No credit card required",
    "Cancel anytime",
  ];
  return (
    <section className="bg-white border-b border-stone-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-slate-500">
          {items.map((item, i) => (
            <span key={item} className="flex items-center gap-3">
              <span className="font-medium text-brand-black">{item}</span>
              {i < items.length - 1 && <span className="text-stone-300" aria-hidden="true">·</span>}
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
      body:  "You've tried spreadsheets. They work for a week, then life happens and you're back to guessing where the money went.",
    },
    {
      title: "The App Problem",
      body:  "Other budgeting apps show you the numbers. But knowing you overspent on dining out doesn't tell you how to fix it.",
    },
    {
      title: "The Advisor Problem",
      body:  "A real financial advisor costs $200–500 an hour. That's not built for families who are still figuring it out.",
    },
  ];
  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mb-14">
          <h2 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
            Most budgeting apps tell you what you spent. They don&apos;t tell you what to do about it.
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {cards.map(({ title, body }) => (
            <Card key={title} className="p-7">
              <h3 className="text-lg font-bold text-brand-black mb-3">{title}</h3>
              <p className="text-slate-600 leading-relaxed">{body}</p>
            </Card>
          ))}
        </div>
        <p className="mt-10 text-lg text-slate-700 leading-relaxed max-w-3xl">
          There&apos;s a better way. A tool that tracks everything and a coach who
          helps you actually use it.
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
      title: "Connect your bank in minutes",
      body:  "Securely link your accounts via Plaid. Your credentials are never stored — only your transactions. Everything syncs automatically so you always have a live picture of your money.",
      icon: (
        <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 10h16M5 6h14M3 14h18M5 18h14" />
        </svg>
      ),
    },
    {
      number: "02",
      title: "Build a budget that actually fits your life",
      body:  "Set up spending categories that match how your family actually lives. Track progress in real time. No rigid methodology to learn — just your money, organized.",
      icon: (
        <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
        </svg>
      ),
    },
    {
      number: "03",
      title: "Add a financial coach to your corner",
      body:  "Connect your Make It Compound coach with one code. They get a read-only view of your budget and transactions so every coaching conversation starts with the full picture — not guesswork.",
      icon: (
        <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      ),
    },
  ];

  return (
    <section id="how-it-works" className="py-20 lg:py-28 bg-white scroll-mt-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="How Compound works"
          title="Simple to start. Powerful over time."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-10">
          {steps.map(({ number, title, body, icon }) => (
            <div key={number}>
              <div className="flex items-center gap-4 mb-5">
                <div className="w-14 h-14 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                  {icon}
                </div>
                <span className="text-4xl lg:text-6xl font-bold text-stone-200 leading-none select-none">
                  {number}
                </span>
              </div>
              <h3 className="text-xl font-bold text-brand-black mb-2">{title}</h3>
              <p className="text-slate-600 leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
        <p className="mt-12 max-w-3xl text-base text-slate-500 leading-relaxed border-l-4 border-brand-gold pl-5">
          The coaching connection is completely optional. Compound is fully featured
          without it — but most people find having a coach changes everything.
        </p>
      </div>
    </section>
  );
}

// ── 5. Feature split ─────────────────────────────────────────────────────────

function FeatureSplitSection() {
  const appFeatures = [
    "Automatic bank sync via Plaid — checking, savings, cards, loans",
    "AI-categorized transactions you can correct in one tap",
    "12-week cash-flow forecast with bill calendar",
    "Sinking funds, debt payoff, and shared family goals",
    "Annual interest tracker — see what your debt actually costs",
    "Year-end tax category map for deductible spending",
    "Read-only household share link (partner or teen view)",
    "Weekly Budget Health Score with AI-generated narrative",
    "Recurring subscription audit + anomaly alerts",
    "Bank-level encryption — keys never leave Cloudflare",
  ];
  const coachFeatures = [
    "Connect your coach with a single code",
    "Coach gets read-only access — they can never change anything",
    "Every session starts with your real data, not estimates",
    "See exactly what your coach can and cannot see",
    "Encrypted session notes — coach-private by design",
    "Remove access instantly, any time",
    "Works with any Make It Compound certified coach",
  ];

  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="The whole picture"
          title="A budgeting app and a coach in your corner — equal parts of the deal."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 items-stretch">
          <Card className="p-8 lg:p-10 flex flex-col">
            <p className="text-xs font-bold text-brand-green uppercase tracking-widest mb-2">Compound · The app</p>
            <h3 className="text-2xl font-bold text-brand-black mb-6">
              Everything you need to take control
            </h3>
            <ul className="space-y-3 mt-2 flex-1">
              {appFeatures.map((f) => (
                <li key={f} className="flex items-start gap-3 text-slate-700">
                  <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
                  {f}
                </li>
              ))}
            </ul>
          </Card>
          {/* Plain div instead of <Card> — Card hardcodes bg-white in its
              own className, which conflicts with bg-brand-green here.
              Tailwind picks the winner by CSS source order, not className
              string order, so the override is unreliable. */}
          <div className="p-8 lg:p-10 flex flex-col rounded-2xl shadow-sm bg-brand-green text-white">
            <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
              Optional · Coaching connection
            </p>
            <h3 className="text-2xl font-bold mb-6 text-white">
              A coach who can actually see your numbers
            </h3>
            <ul className="space-y-3 mt-2 flex-1">
              {coachFeatures.map((f) => (
                <li key={f} className="flex items-start gap-3 text-white/90">
                  <span className="text-brand-gold mt-0.5 shrink-0" aria-hidden="true">✓</span>
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── 6. Security ──────────────────────────────────────────────────────────────

function SecuritySection() {
  const points = [
    {
      title: "Bank-level encryption",
      body:  "All sensitive data is encrypted before it ever touches our servers. Your Plaid credentials are never stored — ever.",
    },
    {
      title: "You control your data",
      body:  "See exactly what your coach can view. Remove access instantly. Delete your account and all your data any time.",
    },
    {
      title: "Built on trusted infrastructure",
      body:  "Powered by Plaid for bank connections — the same technology trusted by Venmo, Robinhood, and thousands of other financial apps.",
    },
  ];

  return (
    <section className="py-20 lg:py-28 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Trust & security"
          title="Your financial data is safe with us"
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
              <p className="text-slate-600 leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── 7. Pricing ───────────────────────────────────────────────────────────────

function PricingSection() {
  const sharedFeatures = [
    `${TRIAL_DAYS}-day free trial`,
    "No credit card required to start",
    "Automatic bank sync",
    "Unlimited budget categories",
    "Transaction history",
    "Optional coach connection",
    "Bank-level data encryption",
  ];

  return (
    <section id="pricing" className="py-20 lg:py-28 bg-brand-cream scroll-mt-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Simple pricing for Compound"
          title="Straightforward pricing. No surprises."
          goldAccent
        />

        <div className="mt-14 max-w-4xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card className="p-8 flex flex-col">
            <h3 className="text-xl font-bold text-brand-black mb-1">Monthly</h3>
            <p className="text-sm text-slate-500 mb-6">Most flexible</p>
            <p className="mb-2">
              <span className="text-5xl font-bold text-brand-black">${PRICE_MONTHLY_USD}</span>
              <span className="text-slate-500 text-sm ml-1">/ month</span>
            </p>
            {/* [PLACEHOLDER: finalize price] */}
            <p className="text-xs text-slate-400 mb-7">Cancel anytime</p>
            <Button href="/signup" variant="secondary" size="md" className="w-full">
              Start Free Trial
            </Button>
          </Card>

          <Card className="p-8 flex flex-col border-2 border-brand-green relative">
            <span className="absolute -top-3 right-6 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
              Save {PRICE_ANNUAL_SAVINGS_PCT}%
            </span>
            <h3 className="text-xl font-bold text-brand-black mb-1">Annual</h3>
            <p className="text-sm text-slate-500 mb-6">Best value</p>
            <p className="mb-1">
              <span className="text-5xl font-bold text-brand-black">${PRICE_ANNUAL_USD}</span>
              <span className="text-slate-500 text-sm ml-1">/ year</span>
            </p>
            {/* [PLACEHOLDER: finalize price] */}
            <p className="text-xs text-slate-400 mb-7">
              Just ${(PRICE_ANNUAL_USD / 12).toFixed(2)}/mo, billed annually
            </p>
            <Button href="/signup" variant="primary" size="md" className="w-full">
              Start Free Trial
            </Button>
          </Card>
        </div>

        <div className="mt-10 max-w-2xl mx-auto bg-white rounded-2xl shadow-sm p-8">
          <p className="text-xs font-bold text-brand-black uppercase tracking-wider mb-4">Both plans include</p>
          <ul className="space-y-2.5">
            {sharedFeatures.map((f) => (
              <li key={f} className="flex items-start gap-3 text-sm text-slate-700">
                <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
                {f}
              </li>
            ))}
          </ul>
        </div>

        <p className="mt-8 text-center text-sm text-slate-500 max-w-2xl mx-auto">
          Already working with a Make It Compound coach? Your coach may have a special
          access code for you. Ask them before signing up.
        </p>
      </div>
    </section>
  );
}

// ── 8. Testimonials ──────────────────────────────────────────────────────────

function TestimonialsSection() {
  // [PLACEHOLDER: real client testimonials] — every quote, name, location, and
  // result badge below is placeholder content. Replace with real data before
  // launch. The result-badge format is the most compelling once real numbers
  // exist — keep that visual prominence.
  const cards = [
    {
      quote:  "[PLACEHOLDER: Client quote about how Compound and the coaching changed their relationship with money]",
      name:   "[PLACEHOLDER: First name, City]",
      result: "[PLACEHOLDER: e.g., Paid off $8,000 in debt in 6 months]",
    },
    {
      quote:  "[PLACEHOLDER: Client quote about finally understanding where their money was going in Compound]",
      name:   "[PLACEHOLDER: First name, City]",
      result: "[PLACEHOLDER: e.g., Saved first emergency fund in 4 months]",
    },
    {
      quote:  "[PLACEHOLDER: Client quote about the coaching connection making sessions more productive]",
      name:   "[PLACEHOLDER: First name, City]",
      result: "[PLACEHOLDER: e.g., Went from no budget to saving 15% of income]",
    },
  ];

  return (
    <section className="py-20 lg:py-28 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Testimonials"
          title="Real families. Real results."
          goldAccent
        />
        <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-6">
          {cards.map((c, i) => (
            <Card key={i} className="p-7 flex flex-col">
              <span className="inline-block self-start bg-brand-green text-white text-xs font-bold px-3 py-1.5 rounded-full mb-5">
                {c.result}
              </span>
              <blockquote className="text-slate-700 leading-relaxed italic mb-5 flex-1">
                &ldquo;{c.quote}&rdquo;
              </blockquote>
              <p className="text-sm font-semibold text-brand-black">— {c.name}</p>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── 9. FAQ ───────────────────────────────────────────────────────────────────

function FaqSection() {
  const items = [
    {
      question: "What is Plaid and is it safe?",
      answer:
        "Plaid is the technology that securely connects your bank accounts to apps like Compound. It's used by Venmo, Robinhood, and thousands of other financial apps. Your bank login credentials are never stored by us — Plaid handles the connection directly.",
    },
    {
      question: "What can my coach see?",
      answer:
        "Your coach gets a read-only view of your budget categories, transaction history, and account balances. They cannot make any changes to your account. You can see a full list of what they can and cannot access inside your settings, and you can remove their access instantly at any time.",
    },
    {
      question: "Do I need a coach to use the app?",
      answer:
        "Not at all. Compound is fully featured on its own. The coaching connection is completely optional and can be added or removed any time from your settings.",
    },
    {
      question: "What happens after my free trial?",
      answer:
        `After ${TRIAL_DAYS} days you'll be prompted to add a payment method to continue. If you choose not to, your account is paused — your data isn't deleted. You can reactivate any time.`,
    },
    {
      question: "Can I cancel anytime?",
      answer:
        "Yes. Cancel from your account settings at any time with no fees or penalties. Your data remains accessible until the end of your billing period.",
    },
    {
      question: "Is my financial data secure?",
      answer:
        "Yes. All sensitive data is encrypted with AES-256 encryption before it's stored. Your Plaid access tokens are encrypted at rest and in transit. We never sell your data to third parties.",
    },
    {
      question: "How is Compound different from YNAB or Monarch?",
      answer:
        "YNAB and Monarch are great tools for people who already know what to do with their money. Compound is built for families who want both the tool and the guidance — a budget tracker and a coach in one place. No other budgeting app has a built-in coaching connection.",
    },
    {
      question: "Can my partner or kids see the budget too?",
      answer:
        "Yes. You can invite a partner into a shared household so both of you see the same data in real time, and you can generate a read-only share link with a kid-friendly \"teen view\" — perfect for showing your teenager how household money works without giving them transaction-level access.",
    },
    {
      question: "How does Compound stop double-counting credit card payments?",
      answer:
        "When you pay a credit card from checking, Compound recognizes the transfer and excludes it from your spending totals — the original purchases on the card were already categorized when they posted. Only the interest portion shows up on a dedicated Interest tracker so you can see exactly what debt is costing you each year.",
    },
  ];

  return (
    <section className="py-20 lg:py-28 bg-brand-cream">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="FAQ"
          title="Questions we get a lot"
          goldAccent
        />
        <div className="mt-12 bg-white rounded-2xl shadow-sm px-6 lg:px-8">
          <Accordion items={items} />
        </div>
      </div>
    </section>
  );
}

// ── 10. Final CTA ────────────────────────────────────────────────────────────

function FinalCtaSection() {
  return (
    <section className="bg-brand-green py-20 lg:py-28 text-white text-center">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
        <p className="text-brand-gold font-semibold text-sm uppercase tracking-widest mb-4">
          Ready when you are
        </p>
        <h2 className="text-4xl lg:text-5xl font-bold leading-tight mb-5">
          Ready to make your money work for you?
        </h2>
        <p className="text-white/80 text-lg mb-10 leading-relaxed">
          Start your free {TRIAL_DAYS}-day trial of Compound today. No credit card
          required. Cancel anytime.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button href="/signup" variant="primary" size="lg">
            Start Free Trial
          </Button>
          <Button href="/book" variant="ghost" size="lg" className="!text-white !border-white/30 hover:!bg-white/10">
            Talk to a Coach First
          </Button>
        </div>
        <p className="mt-6 text-sm">
          <Link href="/login" className="text-brand-gold hover:text-amber-300 transition-colors">
            Already have an account? Sign in →
          </Link>
        </p>
      </div>
    </section>
  );
}
