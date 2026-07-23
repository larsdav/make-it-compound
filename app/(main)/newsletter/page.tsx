import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import NewsletterSignup from "@/components/marketing/NewsletterSignup";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/newsletter" },
  title: "The Compound Newsletter",
  description:
    "Practical, occasional emails on budgeting, financial coaching, and building wealth — for coaches and the people they help. No spam, unsubscribe anytime.",
  openGraph: { url: `${SITE_URL}/newsletter` },
};

export const revalidate = 3600;

const perks = [
  {
    title: "Real money tactics",
    body: "Budgeting frameworks, debt-payoff strategies, and saving habits that actually stick — written plainly, no jargon.",
  },
  {
    title: "Coaching playbooks",
    body: "For financial coaches: client conversation scripts, session structures, and ways to grow a practice on Compound.",
  },
  {
    title: "Product updates",
    body: "A heads-up when we ship something significant. Usually less than one email a month — we keep it light.",
  },
];

export default function NewsletterPage() {
  return (
    <>
      <PageHero
        eyebrow="Newsletter"
        headline="Money tips that actually compound"
        subtitle="Occasional, practical emails on budgeting, coaching, and building wealth. No spam, unsubscribe anytime."
      />

      {/* Signup */}
      <section className="py-16 lg:py-20 bg-brand-cream">
        <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
            <NewsletterSignup
              variant="inline"
              source="newsletter_page"
              heading="Subscribe"
              subheading="Join coaches and money-minded readers getting our best, most practical tips."
            />
          </div>
        </div>
      </section>

      {/* What you'll get */}
      <section className="py-16 lg:py-20 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-8">
            {perks.map((p) => (
              <div key={p.title}>
                <h3 className="font-bold text-brand-black mb-2">{p.title}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{p.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
