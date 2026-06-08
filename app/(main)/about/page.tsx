import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import JsonLd from "@/components/seo/JsonLd";

export const metadata: Metadata = {
  alternates: { canonical: "/about" },
  title: "About",
  description:
    "Compound is the budgeting app built for financial coaches. Learn why we built it, who we serve, and what we believe about money coaching done well.",
};

const beliefs = [
  {
    title: "Coaches Need Real Data",
    desc: "You can't coach what you can't see. Self-reported spreadsheets go stale. Compound gives every coach a live, read-only view of every client.",
  },
  {
    title: "Clients Should Always Own Their Data",
    desc: "Coaches see everything. Coaches change nothing. The client can revoke access in one click and walk away with every record intact.",
  },
  {
    title: "Sessions Should Be About Decisions",
    desc: "The first ten minutes of every coaching session shouldn't be \"what happened since last time?\" Compound surfaces the activity so you can skip to the work.",
  },
];

const audience = [
  {
    title: "Financial Coaches",
    desc: "Solo practitioners running a book of personal-finance clients — debt payoff, savings, cash-flow. You need to see real numbers, not what your client meant to do.",
  },
  {
    title: "Advisors & Planners",
    desc: "Add a live cash-flow lens to a relationship you already own. Light-touch enough to recommend to every client; deep enough to use on your top-tier engagements.",
  },
  {
    title: "Practice Teams",
    desc: "Built for the way coaches actually work — encrypted private session notes, per-client activity feeds, client-onboarding email invites that take seconds.",
  },
];

export default function About() {
  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="About"
        headline="We Built the Tool We Wished Existed."
        subtitle="Compound is the budgeting app built for financial coaches. The version of this product we'd want if we were on either side of the table."
        ctas={[
          { label: "Apply as a Coach", href: "/coaches/apply", variant: "primary" },
          { label: "See Pricing", href: "/pricing", variant: "light" },
        ]}
      />

      {/* ── Why ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="space-y-5 text-gray-600 leading-relaxed text-lg">
            <p className="text-brand-green font-semibold text-sm uppercase tracking-wider">
              Why Compound Exists
            </p>
            <h2 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
              Money Coaching Runs on Data the Coach Can&apos;t See.
            </h2>
            <p>
              Most financial coaches today work with one of two flawed setups: a
              client-maintained spreadsheet that&apos;s out of date by week two,
              or a consumer budgeting app the coach has no view into.
            </p>
            <p>
              Both make the same mistake — they put the data on one side of the
              table and the coaching on the other. So every session starts with
              ten minutes of catching up, decisions get made on stale numbers,
              and the coach has no way to course-correct between sessions.
            </p>
            <p>
              Compound puts the data and the coaching on the same surface.
              Clients get a real budgeting app — automatic bank sync, AI
              categorization, goals, forecasts, the works. Coaches get a
              live, read-only view of every client, plus encrypted session
              notes only they can see.
            </p>
            <p>
              <span className="text-brand-black font-semibold">
                One Tool. Real Numbers. Both Sides of the Table.
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* ── What we believe ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="What We Believe"
              title="A Few Principles, Applied Everywhere."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {beliefs.map(({ title, desc }) => (
              <div
                key={title}
                className="bg-white rounded-2xl shadow-sm p-7 border-t-4 border-brand-gold/40"
              >
                <h3 className="font-bold text-brand-black mb-3 text-lg">{title}</h3>
                <p className="text-gray-600 leading-relaxed text-sm">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Who we serve ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Who We Serve"
              title="Built for the Way Coaches Actually Work."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {audience.map(({ title, desc }) => (
              <div
                key={title}
                className="bg-brand-green-light rounded-2xl p-7"
              >
                <h3 className="font-bold text-brand-black mb-3 text-lg">{title}</h3>
                <p className="text-gray-600 leading-relaxed text-sm">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <SectionHeading
            title="Ready to Upgrade Your Practice?"
            subtitle="Apply for Compound for Coaches — every application reviewed before we grant access to client financial data. 30 days free once approved."
            goldAccent
          />
          <div className="flex flex-col sm:flex-row gap-4 justify-center mt-10">
            <Button href="/coaches/apply" variant="primary" size="lg">
              Apply as a Coach
            </Button>
            <Button href="/signup" variant="secondary" size="lg">
              Try It as an Individual
            </Button>
          </div>
        </div>
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Organization",
          name: "Make It Compound",
          url: "https://makeitcompound.com",
          description:
            "Compound is the budgeting app built for financial coaches, advisors, and planners.",
          sameAs: [
            "https://youtube.com/makeitcompound",
            "https://instagram.com/makeitcompound",
          ],
        }}
      />
    </>
  );
}
