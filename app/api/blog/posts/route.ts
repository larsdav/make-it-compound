/**
 * GET /api/blog/posts?offset=<n>&limit=<n>
 *
 * Paginated slice of the public blog index, newest first — the data source for
 * the `/blog` infinite scroll (`components/marketing/BlogPostGrid`). The first
 * page is server-rendered into the ISR page for SEO; this route serves every
 * page after that as the reader scrolls.
 *
 * Public + unauthenticated (blog content is public). No rate limit: unlike
 * /api/search there is no per-request model call — it's a cached Sanity read,
 * and the response is edge-cacheable per URL (s-maxage=3600, matching the
 * page's `revalidate`). Query params are clamped by `blogPageRange` before
 * they reach the GROQ slice.
 */

import { NextResponse, type NextRequest } from "next/server";
import { fetchBlogPosts, blogPageRange } from "@/lib/blog/posts";

export async function GET(req: NextRequest) {
  const { offset, limit } = blogPageRange(
    req.nextUrl.searchParams.get("offset"),
    req.nextUrl.searchParams.get("limit"),
  );

  // Over-fetch by one to tell the client whether more remain without a
  // separate count round-trip (the page already knows the total; this keeps
  // the route self-describing for any other caller).
  const posts = await fetchBlogPosts(offset, limit + 1);
  const hasMore = posts.length > limit;

  return NextResponse.json(
    { posts: posts.slice(0, limit), hasMore, offset, limit },
    {
      headers: {
        // Public cached content — let the CF edge + browser hold each page.
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
