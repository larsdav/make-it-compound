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
  title: "Zero-Based Budgeting App",
  description:
    "A zero-based budgeting app that gives every dollar of income a job before the month starts. Track each category live and switch methods anytime.",
  alternates: { canonical: "/budgeting-methods/zero-based" },
  openGraph: {
    title: "Zero-Based Budgeting App",
    description:
      "A zero-based budgeting app that gives every dollar of income a job before the month starts. Track each category live and switch methods anytime.",
    url: `${SITE_URL}/budgeting-methods/zero-based`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const FAQ = [
  {
    q: "What's the difference between zero-based budgeting and a regular budget?",
    a: "A regular budget just sets spending limits per category. Zero-based budgeting requires every dollar of income to be assigned somewhere — including savings — so Income minus Assigned always equals exactly zero. Nothing is left unaccounted for.",
  },
  {
    q: "What happens if I go over budget in a category mid-month?",
    a: "Compound's dashboard flags the category with a status-colored bar the moment your actual spend passes what you budgeted, so you can see it right away and decide whether to move money from another category or just spend less for the rest of the month.",
  },
  {
    q: "Do I have to categorize every transaction myself?",
    a: "No. Compound's AI proposes a category for new transactions automatically and only asks you when it isn't confident. Any manual correction you make always overrides the AI, and it learns your recurring merchants so it asks less over time.",
  },
  {
    q: "Can I change my categories after I finish setup?",
    a: "Yes. You can rename, add, or remove categories at any time from your budget settings — removing one keeps its past transaction history intact instead of deleting it.",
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

export default function ZeroBasedPage() {
  const others = METHOD_PAGES.filter((m) => m.slug !== "zero-based");

  return (
    <>
      <JsonLd data={methodBreadcrumb("Zero-Based Budgeting", "zero-based")} />
      <JsonLd data={faqJsonLd} />
      <PageHero
        eyebrow="Budgeting Methods"
        headline="A Zero-Based Budgeting App Where Every Dollar Gets a Job"
        subtitle="Assign every dollar of income to a category before you spend a cent of it — housing, groceries, giving, savings, all of it — until nothing is left unaccounted for."
      />

      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div>
            <p className="text-gray-600 leading-relaxed">
              Zero-based budgeting is the method behind apps like YNAB and EveryDollar — it&apos;s
              also one of six budgeting methods built into Compound, so you can run it without
              giving up bank sync, AI categorization, or a coach if you work with one. The pitch
              is simple: instead of hoping there&apos;s money left at the end of the month, you decide
              where every dollar goes before the month even starts.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              How Zero-Based Budgeting Works
            </Heading>
            <p className="text-gray-600 leading-relaxed mb-4">
              You start with your monthly take-home pay. Compound suggests category groups —
              Giving, Saving, Housing, Transportation, Food, Personal, and Lifestyle — each
              pre-loaded with common categories you can turn on, turn off, rename, or reorder.
            </p>
            <p className="text-gray-600 leading-relaxed">
              As you assign a dollar amount to each category, a running Income / Assigned /
              Remaining total updates live, turning green at exactly $0 and red if you&apos;ve
              over-assigned. You can&apos;t move on until every dollar has a home — that balance-to-zero
              requirement is the whole point of the method, not friction we added on top of it. If
              your income changes later, Compound re-checks the same balance whenever you touch
              your categories, so you&apos;re never left budgeting against a stale number.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Inside Compound&apos;s Zero-Based Dashboard
            </Heading>
            <p className="text-gray-600 leading-relaxed mb-4">
              Once you&apos;re set up, your dashboard shows an income progress ring — received vs.
              expected this month — sitting above a grouped list of every category, each with its
              budget, actual spend, and remaining balance on a status-colored bar.
            </p>
            <p className="text-gray-600 leading-relaxed">
              New transactions get matched to a category automatically: Compound&apos;s AI proposes a
              match with a confidence score, and anything it isn&apos;t sure about lands in a
              &ldquo;Needs a category&rdquo; queue for you to assign in one tap. Manual assignments
              always win over AI, and the first few corrections you make teach the system your
              merchants so it stops asking.
            </p>
          </div>

          <div className="bg-brand-cream rounded-2xl p-6 lg:p-8">
            <Heading level={2} className="mb-4">
              Is Zero-Based Right for You?
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Zero-based rewards people who like precision — you&apos;ll always know exactly where
              every dollar went, and there&apos;s no ambiguous &ldquo;miscellaneous&rdquo; bucket to
              hide behind. The tradeoff is setup time: budgeting fifteen to twenty categories to
              the penny takes longer than picking a percentage split. If that sounds like more
              structure than you want, Compound&apos;s{" "}
              <Link href="/budgeting-methods/50-30-20" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                50/30/20 method
              </Link>{" "}
              gives you three buckets instead of fifteen, and{" "}
              <Link href="/budgeting-methods/pay-yourself-first" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                Pay Yourself First
              </Link>{" "}
              skips categories entirely. And if you work with a coach, the setup is just as
              useful to them: they&apos;ll see the same category breakdown you do, so nothing gets
              lost in translation before your next session.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Switch Anytime — Nothing Gets Deleted
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              You&apos;re not locked into zero-based forever. Change your method any time from
              Settings, and your zero-based setup isn&apos;t wiped — it&apos;s archived. Switch to another
              method and come back within twelve months, and your categories, transaction
              history, and mappings are still there waiting, not rebuilt from scratch.
            </p>
          </div>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Zero-Based Budgeting, Answered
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
            Every dollar, assigned
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try Zero-Based Budgeting Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, assign every category, and watch the AI take over the busywork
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
