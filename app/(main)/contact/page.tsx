import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import Accordion from "@/components/ui/Accordion";
import Button from "@/components/ui/Button";
import { SOCIAL_LINKS } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/contact" },
  title: "Contact & FAQ",
  description:
    "Have a question about financial coaching? Browse the FAQ or reach out directly — book a call, send an email, or follow along on social media.",
};

// ─── Contact options ──────────────────────────────────────────────────────────

const contactOptions = [
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    ),
    label: "Book a Free Call",
    description: "Pick a time that works for you — 30 minutes, no pressure, no pitch.",
    action: <Button href="/book" variant="primary" size="sm">Schedule Now</Button>,
  },
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
    label: "Send an Email",
    description: "Prefer to write it out? Reach me directly and I'll get back to you within 48 hours.",
    action: (
      <a
        href="mailto:hello@makeitcompound.com"
        className="inline-flex items-center justify-center bg-brand-green text-white font-semibold text-sm px-4 py-2 rounded-xl hover:bg-emerald-800 transition-colors"
      >
        hello@makeitcompound.com
      </a>
    ),
  },
  {
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
    label: "Follow Along",
    description: "Get free tips, quick wins, and behind-the-scenes content every week.",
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
      <p className="text-sm text-slate-400">Social links coming soon.</p>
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
    question: "Who is this for?",
    answer:
      "Make It Compound is built for middle-income families who feel like they're doing okay but know they could be doing better. If you have income coming in but aren't sure where it's going — or you've been meaning to start investing, pay off debt, or build savings but can't seem to get traction — you're exactly who I help.",
  },
  {
    question: "How does coaching work?",
    answer:
      "We start with a free 30-minute discovery call to understand where you are and what you want to achieve. From there, if it's a good fit, we work together through a structured program that covers budgeting, debt payoff, saving, and investing — all built around your specific income, goals, and life situation. Sessions are held via video call, and you'll have support between sessions via email.",
  },
  {
    question: "How much does it cost?",
    answer:
      "Coaching packages start at $297 and vary based on the level of support you need. All packages are invoiced directly — no subscription traps. I also offer free resources and a blog if you're not ready for 1-on-1 coaching yet. Book a free call and we'll find the right fit for your budget.",
  },
  {
    question: "How is this different from a financial advisor?",
    answer:
      "Financial advisors typically manage investments for people who already have wealth. I work with families who are still building it — helping you create the habits, systems, and understanding to get there in the first place. I'm a financial coach, not an advisor, so my focus is education and accountability, not managing your portfolio.",
  },
  {
    question: "Do I need to have my finances together before starting?",
    answer:
      "Absolutely not. Most clients come to me feeling behind, overwhelmed, or embarrassed about where they are. That's exactly the right time to start. We begin by getting a clear, judgment-free picture of your situation — and then we build from there. There's no wrong starting point.",
  },
  {
    question: "How long until I see results?",
    answer:
      "Most clients feel more confident and in control within the first two weeks just from having a clear plan. Measurable results — like debt paid down, savings accounts growing, or investments started — typically show within 30 to 90 days depending on your starting point and how actively you implement. Real wealth-building is a multi-year journey, but the early wins come fast.",
  },
  {
    question: "What if I'm in debt?",
    answer:
      "Debt is one of the most common starting points for the families I work with. We'll look at exactly what you owe, build a prioritized payoff plan (whether that's avalanche, snowball, or a hybrid), and make sure you're still building savings alongside it. Being in debt doesn't disqualify you — it's often the main reason to start.",
  },
  {
    question: "Do you work with couples?",
    answer:
      "Yes — and I actually encourage it. Money is one of the top sources of conflict in relationships, and getting on the same page financially can be transformative for a marriage or partnership. Couples sessions are available, and the shared accountability often accelerates results significantly.",
  },
  {
    question: "What if I'm not ready for 1-on-1 coaching?",
    answer:
      "No problem at all. Start with the free Family Budget Starter Kit or explore the blog. These are designed to give you real progress on your own timeline. When you're ready to move faster with personal support, I'll be here.",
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
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Contact"
        headline="Have a Question? I'd Love to Help."
        subtitle="Whether you're ready to start or just exploring your options — reach out. No pressure, no pitch, just a real conversation."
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
                  <p className="text-slate-600 text-sm leading-relaxed">{description}</p>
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
            <h2 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight mb-4">
              Questions I Get All the Time
            </h2>
            <p className="text-slate-600 leading-relaxed">
              Don&apos;t see yours? Book a free call and ask me directly.
            </p>
          </div>

          <div className="bg-brand-cream rounded-3xl p-6 lg:p-10">
            <Accordion items={faqs} />
          </div>

          {/* Bottom CTA */}
          <div className="mt-14 text-center">
            <p className="text-slate-600 mb-5">
              Still have questions? Let&apos;s talk it through.
            </p>
            <Button href="/book" variant="primary" size="lg">
              Book a Free 30-Minute Call
            </Button>
            <p className="text-slate-400 text-xs mt-4">
              No commitment. No pitch. Just clarity.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
