import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ARTICLES, articleBySlug, articlesByCategory } from "../_articles";
import Heading from "@/components/ui/Heading";
import TextLink from "@/components/ui/TextLink";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL } from "@/lib/constants";
import { PUBLISHER_JSONLD } from "@/lib/seo/organization";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return ARTICLES.map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const article = articleBySlug(slug);
  if (!article) notFound();
  return {
    title: article.title,
    description: article.summary,
    alternates: { canonical: `/help/${slug}` },
    openGraph: { url: `${SITE_URL}/help/${slug}` },
  };
}

export default async function HelpArticlePage({ params }: PageProps) {
  const { slug } = await params;
  const article = articleBySlug(slug);
  if (!article) notFound();

  // Sibling articles in the same category — used for inline navigation at the
  // bottom so users can scan adjacent topics without bouncing back to the
  // index every time.
  const grouped = articlesByCategory();
  const siblings = (grouped.get(article.category) ?? []).filter((a) => a.slug !== article.slug);

  const articleUrl = `${SITE_URL}/help/${slug}`;
  const articleLd = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: article.title,
    description: article.summary,
    datePublished: article.publishedAt,
    image: `${SITE_URL}/og-image.png`,
    author: { "@type": "Organization", name: "Make It Compound", url: SITE_URL },
    publisher: PUBLISHER_JSONLD,
    mainEntityOfPage: articleUrl,
  };
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Help Center", item: `${SITE_URL}/help` },
      { "@type": "ListItem", position: 3, name: article.title, item: articleUrl },
    ],
  };

  return (
    <>
      <div className="bg-brand-cream min-h-screen">
        <div className="bg-white border-b border-stone-200">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
            <TextLink href="/help" className="text-sm mb-3 inline-block">
              ← All articles
            </TextLink>
            <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
              {article.category}
            </p>
            <Heading level={1}>{article.title}</Heading>
          </div>
        </div>

        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <article className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
            <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black prose-li:my-1">
              {article.body}
            </div>
          </article>

          {/* Related articles in the same category */}
          {siblings.length > 0 && (
            <section className="mt-8 bg-white rounded-2xl shadow-sm p-6 lg:p-8">
              <h2 className="text-sm font-bold text-brand-black mb-4">
                More in {article.category}
              </h2>
              <ul className="space-y-2">
                {siblings.map((s) => (
                  <li key={s.slug}>
                    <Link
                      href={`/help/${s.slug}`}
                      className="block py-2 text-sm text-gray-700 hover:text-brand-green transition-colors"
                    >
                      {s.title}
                      <span className="text-gray-400 ml-2 text-xs">{s.summary}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="mt-8 bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-6 text-center">
            <p className="text-sm mb-3">Didn&apos;t answer your question?</p>
            <Link
              href="/contact"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold text-sm px-5 py-2.5 rounded-xl hover:bg-gold-light transition-colors"
            >
              Contact support →
            </Link>
          </div>

          <div className="mt-8 flex items-center justify-between text-sm text-gray-500">
            <Link href="/help" className="hover:text-brand-green transition-colors">
              ← All help articles
            </Link>
            <div className="flex gap-5">
              <Link href="/privacy" className="hover:text-brand-green transition-colors">
                Privacy
              </Link>
              <Link href="/terms" className="hover:text-brand-green transition-colors">
                Terms
              </Link>
            </div>
          </div>
        </div>
      </div>

      <JsonLd data={articleLd} />
      <JsonLd data={breadcrumbLd} />
    </>
  );
}
