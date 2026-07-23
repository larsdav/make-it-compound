import { fetchBlogPostRefs } from "@/lib/blog/posts";
import { SITE_URL } from "@/lib/constants";

/**
 * RSS 2.0 feed for the blog. Discovery: linked via `alternates.types` in the
 * root layout metadata and fetched directly by feed readers / content
 * crawlers. Reuses the shared published-only post refs (title/slug/
 * publishedAt), whose underlying Sanity fetch carries an hourly revalidate;
 * the route itself re-renders per request (Sanity fetch result is what's
 * cached), and the Sanity webhook additionally busts /feed.xml on publish.
 */
export const dynamic = "force-dynamic";

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET(): Promise<Response> {
  const posts = await fetchBlogPostRefs();

  const items = posts
    .map(({ title, slug, publishedAt }) => {
      const url = `${SITE_URL}/blog/${slug.current}`;
      return [
        "    <item>",
        `      <title>${escapeXml(title)}</title>`,
        `      <link>${url}</link>`,
        `      <guid isPermaLink="true">${url}</guid>`,
        ...(publishedAt
          ? [`      <pubDate>${new Date(publishedAt).toUTCString()}</pubDate>`]
          : []),
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  const lastBuildDate = posts[0]?.publishedAt
    ? new Date(posts[0].publishedAt).toUTCString()
    : undefined;

  const body = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">`,
    `  <channel>`,
    `    <title>Make It Compound Blog</title>`,
    `    <link>${SITE_URL}/blog</link>`,
    `    <atom:link href="${SITE_URL}/feed.xml" rel="self" type="application/rss+xml"/>`,
    `    <description>Practical personal-finance guidance for families and financial coaches — budgeting, debt payoff, investing, and building wealth.</description>`,
    `    <language>en-US</language>`,
    ...(lastBuildDate ? [`    <lastBuildDate>${lastBuildDate}</lastBuildDate>`] : []),
    items,
    `  </channel>`,
    `</rss>`,
    ``,
  ].join("\n");

  return new Response(body, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      // Edge-cache for an hour — matches the underlying Sanity fetch TTL.
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
