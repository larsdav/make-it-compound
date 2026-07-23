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
  title: "50/30/20 Budget App",
  description:
    "The 50/30/20 budget app with needs, wants, and savings targets that stay in sync with your income automatically — no spreadsheet math required.",
  alternates: { canonical: "/budgeting-methods/50-30-20" },
  openGraph: {
    title: "50/30/20 Budget App",
    description:
      "The 50/30/20 budget app with needs, wants, and savings targets that stay in sync with your income automatically — no spreadsheet math required.",
    url: `${SITE_URL}/budgeting-methods/50-30-20`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const FAQ = [
  {
    q: "Do the 50/30/20 percentages have to be exactly 50, 30, and 20?",
    a: "No. Those are the classic split, but Compound also offers an aggressive-saver preset (60/20/20), a debt-focus preset (50/20/30), or fully custom percentages — the only rule is the three numbers always add up to exactly 100%.",
  },
  {
    q: "What happens to my dollar targets if my income changes?",
    a: "They recalculate automatically. Compound derives each bucket's dollar target from your current income every time you view your budget, so a raise or a pay cut updates every target instantly without you doing any math.",
  },
  {
    q: "Do I have to categorize every transaction myself?",
    a: "No. Compound's AI assigns a bucket to new transactions automatically, and you can change any pill with one tap if it gets one wrong. Manual changes always win and teach the system for next time.",
  },
  {
    q: "What counts as a 'need' versus a 'want'?",
    a: "You decide — Compound lets you assign example categories to each bucket during setup (rent under needs, streaming under wants, for instance) and you can move any category between buckets later if your definition changes.",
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

export default function FiftyThirtyTwentyPage() {
  const others = METHOD_PAGES.filter((m) => m.slug !== "50-30-20");

  return (
    <>
      <JsonLd data={methodBreadcrumb("50/30/20 Budget", "50-30-20")} />
      <JsonLd data={faqJsonLd} />
      <PageHero
        eyebrow="Budgeting Methods"
        headline="A 50/30/20 Budget App That Adjusts With Your Income"
        subtitle="Split your take-home pay into needs, wants, and savings at a fixed ratio — three buckets to watch instead of fifteen categories to maintain."
      />

      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div>
            <p className="text-gray-600 leading-relaxed">
              The 50/30/20 rule splits your take-home pay into three buckets — needs, wants, and
              savings — at a fixed ratio, so you get budgeting guardrails without tracking fifteen
              individual categories. It&apos;s one of six budgeting methods built into Compound, so the
              split runs on your real bank data from day one instead of a spreadsheet you have to
              update by hand.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              How the 50/30/20 Rule Works
            </Heading>
            <p className="text-gray-600 leading-relaxed mb-4">
              You set three percentages that always add up to exactly 100: the classic split is
              50% needs, 30% wants, 20% savings, but Compound also offers an aggressive-saver
              preset (60/20/20), a debt-focus preset (50/20/30), or a fully custom split with
              sliders that redistribute the other two automatically whenever you move one.
            </p>
            <p className="text-gray-600 leading-relaxed">
              Dollar targets are shown next to each percentage and recalculate instantly from your
              income, so a raise or a pay cut updates every target immediately instead of leaving
              you to do the math yourself. Nothing is ever stored stale — the dollar figure is
              always derived from whatever your income is right now.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Inside Compound&apos;s 50/30/20 Dashboard
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              Your dashboard shows three rings, one per bucket, with the outer ring marking your
              dollar target and the inner fill showing actual spend so far this month — green
              under 90%, amber near the line, coral once you&apos;ve gone over. A stacked bar underneath
              shows your real spending split at a glance, and every transaction carries a colored
              pill for its bucket that you can change with one tap. Compound&apos;s AI assigns the
              bucket automatically for new transactions; manual changes always win and teach the
              system for next time.
            </p>
          </div>

          <div className="bg-brand-cream rounded-2xl p-6 lg:p-8">
            <Heading level={2} className="mb-4">
              Is 50/30/20 Right for You?
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              50/30/20 is built for people who want real guardrails without micromanaging every
              subcategory of spending — three numbers to watch instead of fifteen. If you want to
              know exactly how much you spent on groceries versus dining out specifically,
              Compound&apos;s{" "}
              <Link href="/budgeting-methods/zero-based" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                zero-based method
              </Link>{" "}
              or{" "}
              <Link href="/budgeting-methods/envelope" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                envelope budgeting
              </Link>{" "}
              give you that granularity — the trade is more setup and more categories to maintain.
              If even three buckets feels like more than you want to think about,{" "}
              <Link href="/budgeting-methods/pay-yourself-first" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                Pay Yourself First
              </Link>{" "}
              strips budgeting down to a single savings number.
            </p>
          </div>

          <div>
            <Heading level={2} className="mb-4">
              Switch Anytime — Nothing Gets Deleted
            </Heading>
            <p className="text-gray-600 leading-relaxed">
              You&apos;re not locked into 50/30/20 forever. Change your method any time from Settings,
              and your percentages, bucket assignments, and history are archived, not erased.
              Switch away and come back within twelve months, and your split and your transaction
              history are exactly as you left them.
            </p>
          </div>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            50/30/20 Budgeting, Answered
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
            <Link href="/tools/50-30-20-calculator" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
              Try the free 50/30/20 calculator →
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Three buckets. Zero spreadsheets.
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try 50/30/20 Budgeting Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, pick your split, and watch your dollar targets update
            automatically — no card required, cancel anytime.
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
