import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { COMPARISONS, COMPARISON_SLUGS } from "../data";

/**
 * /compare/[competitor] — indexable comparison landing pages (growth WS-3).
 * Content lives in ../data.ts (one entry per competitor, honesty rules in its
 * header). The FAQPage JSON-LD mirrors the visible FAQ exactly.
 */

export function generateStaticParams() {
  return COMPARISON_SLUGS.map((competitor) => ({ competitor }));
}

export async function generateMetadata(
  { params }: { params: Promise<{ competitor: string }> },
): Promise<Metadata> {
  const { competitor } = await params;
  const c = COMPARISONS[competitor];
  if (!c) notFound();
  return {
    title: c.metaTitle,
    description: c.metaDescription,
    alternates: { canonical: `/compare/${c.slug}` },
    openGraph: {
      title: c.metaTitle,
      description: c.metaDescription,
      url: `${SITE_URL}/compare/${c.slug}`,
      siteName: "Make It Compound",
      images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
    },
  };
}

export default async function ComparePage(
  { params }: { params: Promise<{ competitor: string }> },
) {
  const { competitor } = await params;
  const c = COMPARISONS[competitor];
  if (!c) notFound();

  const others = COMPARISON_SLUGS.filter((s) => s !== c.slug);

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Compare", item: `${SITE_URL}/compare` },
      { "@type": "ListItem", position: 3, name: c.metaTitle, item: `${SITE_URL}/compare/${c.slug}` },
    ],
  };
  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: c.faq.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };

  return (
    <>
      <JsonLd data={breadcrumbJsonLd} />
      <JsonLd data={faqJsonLd} />
      <PageHero eyebrow={c.heroEyebrow} headline={c.heroHeadline} subtitle={c.heroSubtitle} />

      {/* ── Verdict ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8 border-l-4 border-brand-gold">
            <p className="text-xs font-bold uppercase tracking-widest text-gold-deep mb-2">
              The honest verdict
            </p>
            <p className="text-gray-700 leading-relaxed">{c.verdict}</p>
          </div>
        </div>
      </section>

      {/* ── Feature table ── */}
      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-6">
            Feature by Feature
          </Heading>
          <div className="overflow-x-auto rounded-2xl border border-stone-200">
            <table className="w-full text-sm text-left">
              <thead className="bg-brand-green-light text-brand-black">
                <tr>
                  <th className="px-4 py-3 font-semibold text-xs uppercase tracking-wider whitespace-nowrap">Feature</th>
                  <th className="px-4 py-3 font-semibold text-xs uppercase tracking-wider">Make It Compound</th>
                  <th className="px-4 py-3 font-semibold text-xs uppercase tracking-wider">{c.themLabel}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {c.rows.map((row) => (
                  <tr key={row.feature} className="bg-white align-top">
                    <td className="px-4 py-3 font-semibold text-brand-black whitespace-nowrap">{row.feature}</td>
                    <td className="px-4 py-3 text-gray-700 min-w-[240px]">{row.compound}</td>
                    <td className="px-4 py-3 text-gray-500 min-w-[200px]">{row.them}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-gray-500">
            Compound claims reflect the shipped product; competitor details are public
            information as of July 2026.
          </p>
        </div>
      </section>

      {/* ── Prose sections ── */}
      <section className="bg-brand-cream py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          {c.sections.map((s) => (
            <div key={s.heading}>
              <Heading level={2} className="mb-4">
                {s.heading}
              </Heading>
              {s.paragraphs.map((p, i) => (
                <p key={i} className="text-gray-600 leading-relaxed mb-4">
                  {p}
                </p>
              ))}
            </div>
          ))}

          {/* The concession — kept prominent on purpose. */}
          <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
            <Heading level={2} className="mb-4">
              When {c.name} Is the Right Choice
            </Heading>
            <ul className="list-disc list-inside space-y-2 text-gray-600 leading-relaxed">
              {c.chooseThem.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ── FAQ (visible mirror of the FAQPage JSON-LD) ── */}
      <section className="bg-white py-12 lg:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Heading level={2} className="mb-8">
            Common Questions
          </Heading>
          <div className="space-y-6">
            {c.faq.map(({ q, a }) => (
              <div key={q} className="bg-brand-cream rounded-2xl p-6">
                <h3 className="font-bold text-brand-black mb-2">{q}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{a}</p>
              </div>
            ))}
          </div>

          <p className="mt-10 text-xs text-gray-500 leading-relaxed">{c.disclaimer}</p>

          <div className="mt-8 flex flex-wrap gap-4 text-sm">
            {others.map((slug) => (
              <Link key={slug} href={`/compare/${slug}`} className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                Compound vs {COMPARISONS[slug]!.name} →
              </Link>
            ))}
            <Link href="/resources/compound-interest-calculator" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
              Compound Interest Calculator →
            </Link>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Decide with your own numbers
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Try Compound Free for {TRIAL_DAYS} Days
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Connect your accounts, import your history, and run your real budget in it —
            no card required, cancel anytime.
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
        </div>
      </section>
    </>
  );
}
