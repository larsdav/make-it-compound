import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { METHOD_PAGES } from "./data";

export const metadata: Metadata = {
  title: "Six Budgeting Methods, One App",
  description:
    "Compound is a budgeting app that bundles six methods in one account — zero-based, envelope, 50/30/20, and more — and lets you switch anytime.",
  alternates: { canonical: "/budgeting-methods" },
  openGraph: {
    title: "Six Budgeting Methods, One App",
    description:
      "Compound is a budgeting app that bundles six methods in one account — zero-based, envelope, 50/30/20, and more — and lets you switch anytime.",
    url: `${SITE_URL}/budgeting-methods`,
    siteName: "Make It Compound",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
  },
};

const itemListJsonLd = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  itemListElement: METHOD_PAGES.map((m, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: m.cardTitle,
    url: `${SITE_URL}/budgeting-methods/${m.slug}`,
  })),
};

export default function BudgetingMethodsPage() {
  return (
    <>
      <JsonLd data={itemListJsonLd} />
      <PageHero
        eyebrow="Budgeting Methods"
        headline="Six Budgeting Methods. One App. Switch Anytime."
        subtitle="Most budgeting apps lock you into one methodology. Compound ships six — pick the one that fits how your brain works, and switch later without starting over."
      />

      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-gray-600 leading-relaxed mb-4">
            Most budgeting apps assume one methodology fits everyone. YNAB and EveryDollar only
            do zero-based. Mint and its successors only do passive tracking, with no methodology
            at all. If the one approach they picked doesn&apos;t match how your brain works, you&apos;re
            stuck forcing it or giving up on budgeting entirely.
          </p>
          <p className="text-gray-600 leading-relaxed">
            Compound ships six methods in one account: Pay Yourself First, 50/30/20, Envelope,
            Zero-Based, Three Buckets, and Custom. You pick one during onboarding based on a
            plain-language description of how it works, and if it turns out to be the wrong fit,
            you change it from Settings any time — your old setup is archived, not deleted, so
            switching back later restores everything instead of starting over. The four pages
            below go deeper on how each method works, who it suits, and how Compound implements
            it, so you can compare them before you choose.
          </p>
        </div>
      </section>

      {/* ── Method card grid ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {METHOD_PAGES.map((m) => (
              <Link
                key={m.slug}
                href={`/budgeting-methods/${m.slug}`}
                className="group bg-white rounded-2xl shadow-sm p-7 flex flex-col gap-3 hover:shadow-md transition-shadow"
              >
                <p className="text-xs font-bold uppercase tracking-widest text-gold-deep">
                  {m.eyebrow}
                </p>
                <p className="text-lg font-bold text-brand-black group-hover:text-brand-green transition-colors leading-snug">
                  {m.cardTitle}
                </p>
                <p className="text-sm text-gray-500 leading-relaxed flex-1">
                  {m.cardBlurb}
                </p>
                <span className="text-sm font-semibold text-brand-green">
                  See how {m.name} works →
                </span>
              </Link>
            ))}
          </div>

          {/* ── The two methods without a dedicated page ── */}
          <div className="mt-8 bg-white rounded-2xl shadow-sm p-6 lg:p-8">
            <Heading level={2} className="mb-3">
              Plus Two More: Three Buckets and Custom
            </Heading>
            <p className="text-sm text-gray-600 leading-relaxed">
              Compound also includes <strong className="text-brand-black">Three Buckets</strong> —
              a simple split between fixed bills, day-to-day spending, and money set aside for
              upcoming expenses — and <strong className="text-brand-black">Custom</strong>, a
              framework your financial coach builds and assigns just for you, if you work with
              one. Both are available in the app; they don&apos;t have a dedicated page here because
              Three Buckets is the default starting point most new users see first, and Custom is
              entirely coach-defined, so there&apos;s no one generic description that fits every
              version of it.
            </p>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Pick one. Switch later.
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try Compound Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, choose the method that fits, and change your mind later without
            losing anything — no card required, cancel anytime.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Start Free Trial
            </Link>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              See Pricing
            </Link>
          </div>
          <p className="text-white/75 text-sm mt-6">
            Still not sure which one fits?{" "}
            <Link href="/tools/budget-method-quiz" className="font-semibold text-brand-gold hover:text-gold-light transition-colors">
              Take the 2-minute budget method quiz →
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
