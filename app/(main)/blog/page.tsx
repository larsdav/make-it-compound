import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import PageHero from "@/components/layout/PageHero";
import Avatar from "@/components/ui/Avatar";
import BlogSearch from "@/components/marketing/BlogSearch";
import BlogPostGrid from "@/components/marketing/BlogPostGrid";
import { CategoryTag, PostImagePlaceholder, formatPostDate } from "@/components/marketing/BlogCard";
import {
  fetchBlogPosts,
  fetchBlogPostCount,
  fetchBlogPostRefs,
  BLOG_PAGE_SIZE,
} from "@/lib/blog/posts";
import { urlFor } from "@/lib/sanity";
import { PUBLISHER_JSONLD } from "@/lib/seo/organization";
import Heading from "@/components/ui/Heading";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  // `types` must be repeated here: a page-level `alternates` REPLACES the
  // root layout's whole alternates object (shallow metadata merge), which
  // would otherwise drop the RSS autodiscovery link exactly where it
  // matters most.
  alternates: {
    canonical: "/blog",
    types: { "application/rss+xml": [{ url: "/feed.xml", title: "Make It Compound Blog" }] },
  },
  title: "Blog",
  description:
    "Free financial guidance for middle-income families. Practical advice on budgeting, debt payoff, investing, and building wealth — no jargon, no gatekeeping.",
  openGraph: { url: `${SITE_URL}/blog` },
};

export const revalidate = 3600;

export default async function Blog() {
  // First page (featured + BLOG_PAGE_SIZE grid cards) is server-rendered for
  // SEO + instant paint; the grid loads further pages on scroll via
  // /api/blog/posts. The count is the client's exact stop condition, and the
  // refs list keeps the Blog JSON-LD complete across all posts.
  const [firstPage, total, refs] = await Promise.all([
    fetchBlogPosts(0, 1 + BLOG_PAGE_SIZE),
    fetchBlogPostCount(),
    fetchBlogPostRefs(),
  ]);

  const featured = firstPage[0];
  const gridPosts = firstPage.slice(1);

  const blogLd = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: "Make It Compound Blog",
    url: `${SITE_URL}/blog`,
    publisher: PUBLISHER_JSONLD,
    blogPost: refs.map((p) => ({
      "@type": "BlogPosting",
      headline: p.title,
      url: `${SITE_URL}/blog/${p.slug.current}`,
      ...(p.publishedAt && { datePublished: p.publishedAt }),
    })),
  };

  return (
    <>
      <JsonLd data={blogLd} />
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Blog"
        headline="Financial Clarity for Real Families"
        subtitle="Practical money advice — no jargon, no gatekeeping, just clear steps you can take today."
      />

      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24">

          {!featured ? (
            <div className="text-center py-24 max-w-md mx-auto">
              <Heading level={2} as="p" className="mb-3">New posts coming soon.</Heading>
              <p className="text-gray-500 leading-relaxed">
                Check back soon — we&apos;re working on fresh content for coaches and families.
              </p>
            </div>
          ) : (
            <>
              {/* ── Semantic search (Vectorize via /api/search) ── */}
              <BlogSearch />

              {/* ── Featured post ── */}
              <Link
                href={`/blog/${featured.slug.current}`}
                className="group block bg-white rounded-3xl overflow-hidden shadow-sm hover:shadow-md transition-shadow mb-16"
              >
                <div className="grid grid-cols-1 lg:grid-cols-2">
                  {/* Image */}
                  <div className="relative aspect-[16/9] lg:aspect-auto lg:min-h-[340px]">
                    {featured.mainImage ? (
                      <Image
                        src={urlFor(featured.mainImage).width(900).height(600).auto("format").quality(80).url()}
                        alt={featured.mainImage.alt ?? featured.title}
                        fill
                        className="object-cover"
                        priority
                        sizes="(max-width: 1024px) 100vw, 50vw"
                      />
                    ) : (
                      <PostImagePlaceholder />
                    )}
                  </div>

                  {/* Copy */}
                  <div className="p-8 lg:p-12 flex flex-col justify-center">
                    <div className="flex items-center gap-3 mb-4">
                      <span className="text-xs font-bold text-brand-gold uppercase tracking-wider">
                        Featured Post
                      </span>
                      {featured.categories?.[0] && (
                        <CategoryTag title={featured.categories[0].title} />
                      )}
                    </div>
                    <Heading level={2} className="mb-3 group-hover:text-brand-green transition-colors">
                      {featured.title}
                    </Heading>
                    {featured.excerpt && (
                      <p className="text-gray-600 leading-relaxed mb-6 line-clamp-3">
                        {featured.excerpt}
                      </p>
                    )}
                    <div className="flex items-center gap-3 mt-auto">
                      {featured.author && (
                        <Avatar name={featured.author.name} size="sm" />
                      )}
                      <div>
                        {featured.author && (
                          <p className="text-sm font-semibold text-brand-black">
                            {featured.author.name}
                          </p>
                        )}
                        {featured.publishedAt && (
                          <p className="text-xs text-gray-400">
                            {formatPostDate(featured.publishedAt)}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </Link>

              {/* ── Post grid (infinite scroll via /api/blog/posts) ── */}
              {gridPosts.length > 0 && (
                <BlogPostGrid
                  initialPosts={gridPosts}
                  nextOffset={1 + gridPosts.length}
                  total={total}
                />
              )}

              {/* Crawlable path to the same older posts the infinite scroll
                  loads via JSON — server-rendered HTML link so non-JS
                  crawlers (and link equity) reach /blog/page/2+. */}
              {total > 1 + gridPosts.length && (
                <p className="mt-12 text-center text-sm font-semibold">
                  <Link
                    href="/blog/page/2"
                    className="text-brand-green hover:underline underline-offset-4"
                  >
                    Browse the archive →
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
