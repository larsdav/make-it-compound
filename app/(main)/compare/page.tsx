import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL } from "@/lib/constants";
import { COMPARISONS, COMPARISON_SLUGS } from "./data";

export const metadata: Metadata = {
  title: "Compound vs YNAB, Monarch, Mint & More",
  description:
    "Honest, feature-by-feature comparisons of Compound against YNAB, Monarch, Mint, EveryDollar & Copilot Money — plus when the other app wins.",
  alternates: { canonical: "/compare" },
  openGraph: {
    url: `${SITE_URL}/compare`,
  },
};

const itemListJsonLd = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: "Compound comparisons",
  itemListElement: COMPARISON_SLUGS.map((slug, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: COMPARISONS[slug]!.name,
    url: `${SITE_URL}/compare/${slug}`,
  })),
};

/** /compare — index of the comparison landing pages (growth WS-3). */
export default function CompareIndexPage() {
  return (
    <>
      <JsonLd data={itemListJsonLd} />
      <PageHero
        eyebrow="Comparisons"
        headline="How Compound Stacks Up"
        subtitle="Feature-by-feature, prices included, with an honest 'when the other app is right' section on every page — because a comparison you can't trust isn't worth reading."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {COMPARISON_SLUGS.map((slug) => {
              const c = COMPARISONS[slug]!;
              return (
                <Link
                  key={slug}
                  href={`/compare/${slug}`}
                  className="group bg-white rounded-2xl shadow-sm p-7 flex flex-col gap-3 hover:shadow-md transition-shadow"
                >
                  <p className="text-xs font-bold uppercase tracking-widest text-gold-deep">
                    {c.heroEyebrow}
                  </p>
                  <p className="text-lg font-bold text-brand-black group-hover:text-brand-green transition-colors leading-snug">
                    {c.heroHeadline}
                  </p>
                  <p className="text-sm text-gray-500 leading-relaxed flex-1">
                    {c.heroSubtitle}
                  </p>
                  <span className="text-sm font-semibold text-brand-green">
                    Read the comparison →
                  </span>
                </Link>
              );
            })}
          </div>

          <p className="mt-10 text-center text-sm text-gray-500">
            Prefer it as a one-pager?{" "}
            <a
              href="/resources/compound-vs-alternatives.pdf"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-brand-green hover:text-brand-gold transition-colors"
            >
              Download the comparison PDF
            </a>
            .
          </p>
        </div>
      </section>
    </>
  );
}
