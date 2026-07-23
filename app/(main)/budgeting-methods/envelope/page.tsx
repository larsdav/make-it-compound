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
  title: "Envelope Budgeting App",
  description:
    "An envelope budgeting app with real carry-forward: fund named envelopes monthly, spend them down, and balances roll into next month automatically.",
  alternates: { canonical: "/budgeting-methods/envelope" },
  openGraph: {
    title: "Envelope Budgeting App",
    description:
      "An envelope budgeting app with real carry-forward: fund named envelopes monthly, spend them down, and balances roll into next month automatically.",
    url: `${SITE_URL}/budgeting-methods/envelope`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const FAQ = [
  {
    q: "What makes envelope budgeting different from zero-based budgeting?",
    a: "Both assign spending to named categories, but envelopes carry their balance forward — an unspent amount rolls into next month as a head start, and an overspent envelope rolls forward as a real deficit. Zero-based categories reset each month instead.",
  },
  {
    q: "What happens if I overspend an envelope?",
    a: "The overage carries into next month as a negative balance you have to fund your way out of — there's no floor at zero. Compound shows it as a red carry chip so you always know which envelopes are in the hole.",
  },
  {
    q: "Do my envelopes have to add up to my full income?",
    a: "No. Compound tracks whatever is left unfunded so you can decide what to do with it — some people fund every dollar, others leave a portion outside the envelope system entirely.",
  },
  {
    q: "Can I add or remove an envelope after I finish setup?",
    a: "Yes. You can add a new envelope, rename one, or archive one at any time from your budget settings — archiving keeps its history and carry balance intact instead of deleting it.",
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

export default function EnvelopePage() {
  const others = METHOD_PAGES.filter((m) => m.slug !== "envelope");

  return (
    <>
      <JsonLd data={methodBreadcrumb("Envelope Budgeting", "envelope")} />
      <JsonLd data={faqJsonLd} />
      <PageHero
        eyebrow="Budgeting Methods"
        headline="An Envelope Budgeting App With Real Carry-Forward Balances"
        subtitle="Fund named envelopes each month, spend them down, and whatever is left — or overspent — carries into next month instead of resetting to zero."
      />

      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div>
            <p className="text-gray-600 leading-relaxed">
              Envelope budgeting is the digital version of the classic cash-envelope system —
              except the envelopes carry a real balance instead of resetting to empty every
              payday. It&apos;s one of six budgeting methods built into Compound, so you get the
              strict discipline of envelopes without giving up bank sync, automatic
              categorization, or a coach if you work with one.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              How Envelope Budgeting Works
            </Heading>
            <p className="text-gray-600 leading-relaxed mb-4">
              You create a named envelope for each area of spending — groceries, gas, dining out,
              whatever you want to track — and give each one a monthly funding amount. Envelopes
              don&apos;t have to add up to your full income; Compound shows you what&apos;s left unfunded so
              you can decide what to do with it.
            </p>
            <p className="text-gray-600 leading-relaxed">
              Every dollar you spend against an envelope comes off its balance for the month.
              Whatever is left over rolls into next month as a head start — and if you overspend,
              that shortfall rolls into next month too, as a real deficit you have to fund your way
              out of. There&apos;s no forgiving reset to zero. That carry-forward is the entire point of
              the method: it&apos;s what makes an envelope feel different from a category that quietly
              refills itself every 30 days.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Inside Compound&apos;s Envelope Dashboard
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Your dashboard opens on a month rollup — total funded, total carried, and total
              remaining across every envelope — followed by a spend-down bar per envelope showing
              progress against funded-plus-carry-in, with a carry chip in green for a surplus or red
              for a deficit so you know instantly which envelopes need attention. New transactions
              land in a &ldquo;Needs an envelope&rdquo; queue that Compound&apos;s AI tries to fill
              automatically; anything you assign or reassign by hand always overrides the AI, and
              you can pull a transaction back out of an envelope entirely if you assigned it to the
              wrong one.
            </p>
          </div>

          <div className="bg-brand-cream rounded-2xl p-6 lg:p-8">
            <Heading level={2} className="mb-4">
              Is Envelope Budgeting Right for You?
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Envelopes suit people who&apos;ve used the cash-envelope system before, or anyone who
              wants spending limits with real consequences — a month you overspend groceries
              actually costs you groceries budget next month, not a clean slate. If a fresh start
              every month sounds better than carrying a deficit forward, Compound&apos;s{" "}
              <Link href="/budgeting-methods/zero-based" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                zero-based method
              </Link>{" "}
              gives you the same category-by-category control without the carry, and{" "}
              <Link href="/budgeting-methods/50-30-20" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                50/30/20
              </Link>{" "}
              trades granular envelopes for three simple buckets.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Switch Anytime — Nothing Gets Deleted
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              You&apos;re not locked into envelopes forever. Change your method any time from Settings,
              and your envelopes and their entire carry history are archived, not erased. Switch
              away and come back within twelve months, and every envelope&apos;s balance picks up
              exactly where it left off.
            </p>
          </div>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Envelope Budgeting, Answered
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
            Fund it. Spend it. Carry it.
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try Envelope Budgeting Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, fund your envelopes, and let real carry-forward balances keep
            you honest — no card required, cancel anytime.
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
