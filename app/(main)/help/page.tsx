import type { Metadata } from "next";
import Link from "next/link";
import { ARTICLES, CATEGORY_ORDER, articlesByCategory } from "./_articles";
import Heading from "@/components/ui/Heading";
import TextLink from "@/components/ui/TextLink";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/help" },
  title: "Help Center",
  description:
    "Guides for getting started with Compound, security, billing, coaching, and data — searchable articles for every common question.",
  openGraph: { url: `${SITE_URL}/help` },
};

export default function HelpIndex() {
  const grouped = articlesByCategory();

  const helpCollectionLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Help Center",
    url: `${SITE_URL}/help`,
    mainEntity: {
      "@type": "ItemList",
      itemListElement: ARTICLES.map((article, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: article.title,
        url: `${SITE_URL}/help/${article.slug}`,
      })),
    },
  };

  return (
    <>
      <div className="bg-brand-cream min-h-screen">
        <div className="bg-white border-b border-stone-200">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
            <TextLink href="/" className="text-sm mb-4 inline-block">
              ← Make It Compound
            </TextLink>
            <Heading level={1}>Help Center</Heading>
            <p className="text-gray-500 text-sm mt-2">
              {ARTICLES.length} articles covering the most common questions. Can&apos;t find an answer?{" "}
              <TextLink href="/contact">
                Get in touch
              </TextLink>
              .
            </p>
          </div>
        </div>

        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid gap-8 md:gap-10">
            {CATEGORY_ORDER.map((category) => {
              const articles = grouped.get(category) ?? [];
              if (articles.length === 0) return null;
              return (
                <section key={category} className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
                  <h2 className="text-sm font-bold text-brand-gold uppercase tracking-widest mb-5">
                    {category}
                  </h2>
                  <ul className="space-y-3">
                    {articles.map((article) => (
                      <li key={article.slug}>
                        <Link
                          href={`/help/${article.slug}`}
                          className="block py-2 group"
                        >
                          <div className="flex items-baseline justify-between gap-4">
                            <span className="text-base font-semibold text-brand-black group-hover:text-brand-green transition-colors">
                              {article.title}
                            </span>
                            <span className="text-xs text-gray-400 group-hover:text-brand-green transition-colors flex-shrink-0">
                              Read →
                            </span>
                          </div>
                          <p className="text-sm text-gray-500 mt-1 leading-relaxed">
                            {article.summary}
                          </p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          {/* Bottom CTA */}
          <div className="mt-10 bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-8 text-center">
            <h3 className="text-xl font-bold mb-2">Still Need Help?</h3>
            <p className="text-paper/90 text-sm mb-5 leading-relaxed">
              We aim to reply within one business day. Coaching clients can also reach out
              directly through their coach.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/contact"
                className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold text-sm px-6 py-3 rounded-xl hover:bg-gold-light transition-colors"
              >
                Contact support
              </Link>
              <Link
                href="/pricing"
                className="inline-flex items-center justify-center bg-white text-brand-green font-bold text-sm px-6 py-3 rounded-xl hover:bg-stone-50 transition-colors"
              >
                See pricing
              </Link>
            </div>
          </div>
        </div>
      </div>

      <JsonLd data={helpCollectionLd} />
    </>
  );
}
