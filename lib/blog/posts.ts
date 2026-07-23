/**
 * Shared blog-post fetching for the `/blog` list surface.
 *
 * ONE projection + fetch used by both the ISR page (`app/(main)/blog/page.tsx`,
 * first page, server-rendered for SEO) and the paginated REST route
 * (`app/api/blog/posts`, subsequent pages fetched client-side as the reader
 * scrolls). Keeping the projection here means the two never drift.
 *
 * Pagination is offset-based over the full `publishedAt desc` ordering. GROQ
 * slice ranges must be literals (they can't be $params), so callers pass
 * already-validated non-negative integers — see `blogPageRange` for the
 * clamp the REST route uses on untrusted query params.
 */

import { client } from "@/lib/sanity";

/** Grid page size — server renders the featured post + the first PAGE_SIZE
 *  grid cards; each scroll-triggered fetch pulls PAGE_SIZE more. */
export const BLOG_PAGE_SIZE = 12;

/** Hard ceiling on a single REST page, independent of PAGE_SIZE, so a crafted
 *  `?limit=` can't ask Sanity for the whole dataset in one call. */
export const BLOG_MAX_PAGE_SIZE = 24;

export interface BlogCategory {
  title: string;
}

export interface BlogAuthor {
  name: string;
  image: { asset: { _ref: string } } | null;
}

export interface BlogPost {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  excerpt: string | null;
  mainImage: { asset: { _ref: string }; alt?: string } | null;
  categories: BlogCategory[] | null;
  author: BlogAuthor | null;
}

/**
 * Shared GROQ filter: only posts whose publish time has arrived. A future
 * `publishedAt` is how editors schedule a post — without this every surface
 * (list, count, JSON-LD refs, sitemap, detail) showed it the moment it was
 * saved. Undated posts (`publishedAt` is nullable) stay visible, matching
 * the pre-filter behavior. Paired with hourly fetch revalidation below so a
 * scheduled post actually appears within an hour of its publish time (the
 * Sanity webhook only fires on edits, not when a scheduled time arrives).
 */
export const PUBLISHED_FILTER = `(!defined(publishedAt) || publishedAt <= now())`;

const POST_PROJECTION = `{
  _id,
  title,
  slug,
  publishedAt,
  excerpt,
  mainImage,
  "categories": categories[]->{ title },
  "author": author->{ name, image }
}`;

function sanityConfigured(): boolean {
  const id = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  return Boolean(id) && id !== "placeholder";
}

/**
 * A slice of posts, newest first. `offset`/`limit` MUST be validated
 * non-negative integers (the values are interpolated into the GROQ slice,
 * which can't take params). Returns `[]` when Sanity isn't configured at
 * build time — the same guard the page uses so an unconfigured build bakes an
 * empty list rather than crashing (2026-07-10 incident).
 */
export async function fetchBlogPosts(offset: number, limit: number): Promise<BlogPost[]> {
  if (!sanityConfigured()) return [];
  const start = Math.max(0, Math.floor(offset));
  const end = start + Math.max(0, Math.floor(limit));
  return client.fetch(
    `*[_type == "post" && ${PUBLISHED_FILTER}] | order(publishedAt desc) [${start}...${end}] ${POST_PROJECTION}`,
    {},
    { next: { revalidate: 3600 } },
  );
}

/** Total published-post count — lets the client know exactly when to stop
 *  fetching (no trailing empty request). `0` when Sanity isn't configured. */
export async function fetchBlogPostCount(): Promise<number> {
  if (!sanityConfigured()) return 0;
  return client.fetch(
    `count(*[_type == "post" && ${PUBLISHED_FILTER}])`,
    {},
    { next: { revalidate: 3600 } },
  );
}

export interface BlogPostRef {
  title: string;
  slug: { current: string };
  publishedAt: string | null;
}

/** Minimal fields for EVERY post — only for the `/blog` `Blog` JSON-LD, so the
 *  structured-data post list stays complete even though the page itself now
 *  renders one page at a time. `[]` when Sanity isn't configured. */
export async function fetchBlogPostRefs(): Promise<BlogPostRef[]> {
  if (!sanityConfigured()) return [];
  return client.fetch(
    `*[_type == "post" && ${PUBLISHED_FILTER}] | order(publishedAt desc) { title, slug, publishedAt }`,
    {},
    { next: { revalidate: 3600 } },
  );
}

/** Clamp untrusted REST query params to a safe (offset, limit) pair. */
export function blogPageRange(rawOffset: unknown, rawLimit: unknown): { offset: number; limit: number } {
  const offset = Math.max(0, Math.floor(Number(rawOffset)) || 0);
  const limitNum = Math.floor(Number(rawLimit)) || BLOG_PAGE_SIZE;
  const limit = Math.min(BLOG_MAX_PAGE_SIZE, Math.max(1, limitNum));
  return { offset, limit };
}
