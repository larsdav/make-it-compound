import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { METHOD_PAGES } from "../data";
import { methodBreadcrumb } from "../breadcrumb";

export const metadata: Metadata = {
  title: "Pay Yourself First App",
  description:
    "The pay yourself first app for people who hate categories: set one savings target, see what's left to spend, and graduate to more structure later.",
  alternates: { canonical: "/budgeting-methods/pay-yourself-first" },
  openGraph: {
    title: "Pay Yourself First App",
    description:
      "The pay yourself first app for people who hate categories: set one savings target, see what's left to spend, and graduate to more structure later.",
    url: `${SITE_URL}/budgeting-methods/pay-yourself-first`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const FAQ = [
  {
    q: "Does Pay Yourself First use budget categories at all?",
    a: "No. It's the one method in Compound with no transaction categories at all — your transactions land in a plain feed, and the only number that matters is available to spend, which is your income minus your savings target.",
  },
  {
    q: "How does Compound know if I actually paid myself first?",
    a: "It looks for an outbound transfer from a connected checking account that roughly matches your target in the first few days of the month. If it can't find one yet, it says so plainly rather than assuming you skipped it — it may just not be connected.",
  },
  {
    q: "Can I set my savings target as a percentage instead of a dollar amount?",
    a: "Yes. You can pick a fixed dollar amount or a percentage of your income, with suggested chips at 10%, 15%, and 20%, or a slider anywhere from 5% to 50%.",
  },
  {
    q: "Will I ever need to switch to a more detailed method?",
    a: "Maybe, and Compound is built to make that easy. After 60 days on Pay Yourself First, your dashboard offers a dismissible prompt to try a more structured method — you can ignore it indefinitely or switch whenever you're ready.",
  },
];

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

export default function PayYourselfFirstPage() {
  const others = METHOD_PAGES.filter((m) => m.slug !== "pay-yourself-first");

  return (
    <>
      <JsonLd data={methodBreadcrumb("Pay Yourself First", "pay-yourself-first")} />
      <JsonLd data={faqJsonLd} />
      <PageHero
        eyebrow="Budgeting Methods"
        headline="A Pay Yourself First App for People Who Hate Budget Categories"
        subtitle="Save a set amount every payday, then spend the rest however you like. No categories, no line items — just one number."
      />

      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div>
            <p className="text-gray-600 leading-relaxed">
              Pay Yourself First is the simplest budgeting method there is: decide how much to
              save, move it first, and spend the rest however you want — no categories, no
              envelopes, no tracking every receipt. It&apos;s one of six budgeting methods built into
              Compound, built deliberately as the on-ramp for anyone who finds categorized
              budgeting overwhelming or has never budgeted before.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              How Pay Yourself First Works
            </Heading>
            <p className="text-gray-600 leading-relaxed mb-4">
              You set one savings target — a fixed dollar amount or a percentage of your income,
              with suggested chips at 10%, 15%, and 20% and a slider from 5% to 50% if you want
              something in between.
            </p>
            <p className="text-gray-600 leading-relaxed">
              From there, Compound shows you one number: available to spend, which is always your
              income minus your savings target. Nothing else gets subtracted — no bills, no line
              items — because adding more math back in would defeat the point of the method.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Inside Compound&apos;s Pay Yourself First Dashboard
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Your dashboard leads with an available-to-spend hero and a progress bar that turns
              from green to amber to coral as you approach and pass that number, plus a
              savings-status card showing your target and whether Compound can see the transfer
              hit your savings account yet. Below that is a plain transaction feed — no categories
              to assign — with a flag option on any transaction you want to bring up with your
              coach at your next session. After 60 days, the dashboard offers a gentle, dismissible
              nudge to graduate to a more structured method once you&apos;re ready for one.
            </p>
          </div>

          <div className="bg-brand-cream rounded-2xl p-6 lg:p-8">
            <Heading level={2} className="mb-4">
              Is Pay Yourself First Right for You?
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              This method is built for beginners and for anyone who has bounced off budgeting apps
              before because categorizing every transaction felt like a chore. If you already know
              you want to see spending broken out by category, Compound&apos;s{" "}
              <Link href="/budgeting-methods/50-30-20" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                50/30/20 method
              </Link>{" "}
              gives you three simple buckets, and{" "}
              <Link href="/budgeting-methods/zero-based" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                zero-based
              </Link>{" "}
              or{" "}
              <Link href="/budgeting-methods/envelope" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                envelope budgeting
              </Link>{" "}
              give you full category-level control. Pay Yourself First is deliberately meant to be
              outgrown — it&apos;s there to build the one habit that matters most (saving
              automatically) before you take on more structure, not to be the permanent answer for
              everyone.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Switch Anytime — Nothing Gets Deleted
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              You&apos;re not locked into Pay Yourself First forever. Change your method any time from
              Settings, and your savings target and history are archived, not erased. Switch to a
              more structured method when you&apos;re ready, and if you ever want to come back,
              everything is exactly where you left it.
            </p>
          </div>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Pay Yourself First, Answered
          </Heading>
          <div className="space-y-6">
            {FAQ.map(({ q, a }) => (
              <div key={q} className="bg-white rounded-2xl shadow-sm p-6">
                <h3 className="font-bold text-brand-black mb-2">{q}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{a}</p>
              </div>
            ))}
          </div>

          <div className="mt-10 flex flex-wrap gap-4 text-sm">
            {others.map((m) => (
              <Link key={m.slug} href={`/budgeting-methods/${m.slug}`} className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                {m.cardTitle} →
              </Link>
            ))}
            <Link href="/budgeting-methods" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
              All Budgeting Methods →
            </Link>
            <Link href="/tools/budget-method-quiz" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
              Not sure this method fits? Take the 2-minute quiz →
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            One number. That&apos;s it.
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try Pay Yourself First Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, set your savings target, and see what&apos;s actually left to spend
            — no card required, cancel anytime.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Start Free Trial
            </Link>
            <Link
              href="/budgeting-methods"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              Compare All Methods
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
