import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import Accordion from "@/components/ui/Accordion";
import Button from "@/components/ui/Button";
import { SOCIAL_LINKS } from "@/lib/constants";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { PRICE_MONTHLY_USD, PRICE_ANNUAL_USD } from "@/app/(main)/_home/pricing-constants";
import Heading from "@/components/ui/Heading";
import JsonLd from "@/components/seo/JsonLd";
import HubSpotChat from "@/components/marketing/HubSpotChat";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/contact" },
  title: "Contact & FAQ",
  description:
    "Questions about Compound? Sign up as a coach, email us, or follow along on social.",
  openGraph: { url: `${SITE_URL}/contact` },
};

// ─── Contact options ──────────────────────────────────────────────────────────

const contactOptions = [
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
    label: "Apply as a Coach",
    description: "Run a money-coaching practice? Apply to bring your clients onto Compound.",
    action: <Button href="/coaches/apply" variant="accent" size="sm">Apply as a Coach</Button>,
  },
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
    label: "Send an Email",
    description: "Have a question or want to talk? Reach us directly and we'll get back to you within 48 hours.",
    action: (
      <a
        href="mailto:hello@makeitcompound.com"
        className="inline-flex items-center justify-center bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm px-4 py-2 rounded-xl hover:bg-pine transition-colors"
      >
        hello@makeitcompound.com
      </a>
    ),
  },
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
      </svg>
    ),
    label: "Follow Along",
    description: "Get product updates and money-coaching content from our channels.",
    action: <SocialLinks />,
  },
];

// ─── Social icons ─────────────────────────────────────────────────────────────

const socialIcons = {
  instagram: (
    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" />
    </svg>
  ),
  youtube: (
    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  ),
  tiktok: (
    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.5 2.89 2.89 0 01-2.89-2.89 2.89 2.89 0 012.89-2.89c.28 0 .54.04.79.1V9.01a6.32 6.32 0 00-.79-.05 6.34 6.34 0 00-6.34 6.34 6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.33-6.34V8.69a8.18 8.18 0 004.78 1.52V6.79a4.85 4.85 0 01-1.01-.1z" />
    </svg>
  ),
  facebook: (
    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.413c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z" />
    </svg>
  ),
};

function SocialLinks() {
  const links = [
    { key: "instagram" as const, label: "Instagram", url: SOCIAL_LINKS.instagram },
    { key: "facebook" as const, label: "Facebook Group", url: SOCIAL_LINKS.facebook },
    { key: "youtube" as const, label: "YouTube", url: SOCIAL_LINKS.youtube },
    { key: "tiktok" as const, label: "TikTok", url: SOCIAL_LINKS.tiktok },
  ].filter((s) => s.url);

  if (links.length === 0) {
    return (
      <p className="text-sm text-gray-400">Social links coming soon.</p>
    );
  }

  return (
    <div className="flex items-center gap-3">
      {links.map(({ key, label, url }) => (
        <a
          key={key}
          href={url}
          aria-label={`Follow on ${label}`}
          target="_blank"
          rel="noopener noreferrer"
          className="w-11 h-11 rounded-xl bg-brand-green-light text-brand-green flex items-center justify-center hover:bg-brand-green hover:text-white transition-colors"
        >
          {socialIcons[key]}
        </a>
      ))}
    </div>
  );
}

// ─── FAQ data ─────────────────────────────────────────────────────────────────

const faqs = [
  {
    question: "Who is Compound built for?",
    answer:
      "Compound is the budgeting app built for financial coaches, advisors, and planners — and the clients they work with. Individuals can use it on their own, too.",
  },
  {
    question: "How do I apply as a coach?",
    answer:
      "Head to /coaches/apply and fill out a short form — your background and how you work with clients. Every application is reviewed before we grant access to client financial data. You’ll hear back within 2 business days.",
  },
  {
    question: "What do my clients see vs. what I see?",
    answer:
      "Your clients see the full Compound app — budget, transactions, goals, accounts. You see the same data, read-only. They never see your session notes; you can never change their data.",
  },
  {
    question: "How does client billing work?",
    answer:
      `Coach plans include sponsored client seats (10–50 depending on tier) that cover your clients' Compound subscriptions — they never see a bill. Extra seats are $10/month each, or clients can subscribe themselves at $${PRICE_MONTHLY_USD}/month (or $${PRICE_ANNUAL_USD}/year). Your coach plan also includes your own Compound app.`,
  },
  {
    question: "Can I use Compound just for myself?",
    answer:
      `Yes. Compound is a complete budgeting app on its own — start a ${TRIAL_DAYS}-day free trial at $${PRICE_MONTHLY_USD}/month. The coach features are entirely separate.`,
  },
  {
    question: "Is my financial data secure?",
    answer:
      "Plaid access tokens are encrypted with AES-256-GCM. Session notes are encrypted at rest. Database queries are scoped per-user — only the customer, their connected coach, and platform admin can read their rows.",
  },
];

// ─── Page ─────────────────────────────────────────────────────────────────────

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: faqs.map(({ question, answer }) => ({
    "@type": "Question",
    name: question,
    acceptedAnswer: { "@type": "Answer", text: answer },
  })),
};

export default function Contact() {
  return (
    <>
      <JsonLd data={faqSchema} />
      <HubSpotChat />
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Contact"
        headline="Got a Question? We'd Love to Hear from You."
        subtitle="Whether you're signing up as a coach, evaluating Compound for your practice, or just trying it for yourself — get in touch."
      />

      {/* ── Contact options ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {contactOptions.map(({ icon, label, description, action }) => (
              <div
                key={label}
                className="bg-white rounded-2xl p-8 shadow-sm flex flex-col items-center text-center gap-5"
              >
                <div className="w-14 h-14 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                  {icon}
                </div>
                <div className="flex-1">
                  <h3 className="font-bold text-brand-black text-lg mb-2">{label}</h3>
                  <p className="text-gray-600 text-sm leading-relaxed">{description}</p>
                </div>
                {action}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── FAQ ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-14">
            <p className="text-brand-gold font-bold text-xs uppercase tracking-widest mb-3">
              FAQ
            </p>
            <Heading level={1} as="h2" className="mb-4">
              Questions We Get All the Time
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Don&apos;t see yours? Email us and we&apos;ll add it.
            </p>
          </div>

          <div className="bg-brand-cream rounded-3xl p-6 lg:p-10">
            <Accordion items={faqs} />
          </div>
        </div>
      </section>
    </>
  );
}
