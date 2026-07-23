import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import PageHero from "@/components/layout/PageHero";
import { PostCard } from "@/components/marketing/BlogCard";
import { fetchBlogPosts, fetchBlogPostCount, BLOG_PAGE_SIZE } from "@/lib/blog/posts";
import { SITE_URL } from "@/lib/constants";

/**
 * Crawlable blog archive — /blog/page/2, /blog/page/3, …
 *
 * The /blog index is an infinite-scroll surface: posts past the first
 * BLOG_PAGE_SIZE load client-side from /api/blog/posts (JSON), which non-JS
 * crawlers never follow — so older posts were reachable only via the sitemap,
 * with no internal link equity flowing to them. These server-rendered pages
 * give every post a crawlable HTML path: /blog links "Browse the archive →"
 * here, and each page links prev/next. The infinite scroll stays the human
 * UX; this is the progressive-enhancement fallback and crawler path.
 *
 * Page numbering: /blog shows the featured post + BLOG_PAGE_SIZE cards
 * (1 + 12 = 13 posts); archive page n (n ≥ 2) shows the next 12-post slices,
 * so page 2 starts at offset 13. Page 1 IS /blog — /blog/page/1 301s there
 * so the same content never lives at two URLs.
 */

export const revalidate = 3600;

// Every page renders on-demand + ISR; no build-time param enumeration needed
// (post count changes with publishes, and the sitemap already lists posts).
export function generateStaticParams(): Array<{ n: string }> {
  return [];
}

const FIRST_PAGE_COUNT = 1 + BLOG_PAGE_SIZE;

/** Parse + validate the page number; null for anything non-canonical. */
function parsePageNumber(raw: string): number | null {
  if (!/^[0-9]{1,4}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function archiveOffset(n: number): number {
  return FIRST_PAGE_COUNT + (n - 2) * BLOG_PAGE_SIZE;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ n: string }>;
}): Promise<Metadata> {
  const { n: raw } = await params;
  const n = parsePageNumber(raw);
  if (n === null) notFound();
  if (n === 1) permanentRedirect("/blog");
  return {
    title: `Blog — Page ${n}`,
    description: `Older posts from the Make It Compound blog — page ${n} of the archive.`,
    alternates: { canonical: `/blog/page/${n}` },
    openGraph: { url: `${SITE_URL}/blog/page/${n}` },
  };
}

export default async function BlogArchivePage({
  params,
}: {
  params: Promise<{ n: string }>;
}) {
  const { n: raw } = await params;
  const n = parsePageNumber(raw);
  if (n === null) notFound();
  if (n === 1) permanentRedirect("/blog");

  const [posts, total] = await Promise.all([
    fetchBlogPosts(archiveOffset(n), BLOG_PAGE_SIZE),
    fetchBlogPostCount(),
  ]);
  if (posts.length === 0) notFound();

  const hasNext = archiveOffset(n) + posts.length < total;
  const prevHref = n === 2 ? "/blog" : `/blog/page/${n - 1}`;

  return (
    <>
      <PageHero
        eyebrow="Blog Archive"
        headline={`Older Posts — Page ${n}`}
        subtitle="Practical money advice — no jargon, no gatekeeping, just clear steps you can take today."
      />

      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {posts.map((post) => (
              <PostCard key={post._id} post={post} />
            ))}
          </div>

          <nav
            aria-label="Blog archive pages"
            className="mt-12 flex items-center justify-between text-sm font-semibold"
          >
            <Link
              href={prevHref}
              className="text-brand-green hover:underline underline-offset-4"
            >
              ← Newer posts
            </Link>
            {hasNext && (
              <Link
                href={`/blog/page/${n + 1}`}
                className="text-brand-green hover:underline underline-offset-4"
              >
                Older posts →
              </Link>
            )}
          </nav>
        </div>
      </div>
    </>
  );
}
