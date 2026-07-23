import { MetadataRoute } from "next";
import { client } from "@/lib/sanity";
import { SITE_URL } from "@/lib/constants";
import { logger } from "@/lib/log";
import { ARTICLES } from "@/app/(main)/help/_articles";
import { PUBLISHED_FILTER } from "@/lib/blog/posts";
import { COMPARISON_SLUGS } from "@/app/(main)/compare/data";

// Evaluate per-request, NOT at build. A statically-baked sitemap runs the D1
// coach-profiles query below in the Node build environment where D1 is never
// bound — the catch fires every time and coach landing pages silently never
// appear in the shipped sitemap (confirmed live 2026-07-07: zero /c/ entries).
// In the worker the binding exists, so per-request evaluation is the fix;
// sitemap fetch volume is low enough that the D1 + Sanity reads don't matter.
export const dynamic = "force-dynamic";

// Freshness signal for hand-authored routes (Google ignores
// changeFrequency/priority; lastModified is the hint it reads). Bump when
// marketing/help content meaningfully changes.
const STATIC_CONTENT_UPDATED = new Date("2026-07-07");

const log = logger.child({ module: "sitemap" });

const staticRoutes: MetadataRoute.Sitemap = ([
  { url: SITE_URL, priority: 1.0, changeFrequency: "weekly" },
  { url: `${SITE_URL}/about`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/blog`, priority: 0.9, changeFrequency: "daily" },
  { url: `${SITE_URL}/resources`, priority: 0.8, changeFrequency: "weekly" },
  { url: `${SITE_URL}/resources/debt-payoff-calculator`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/resources/rent-vs-buy`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/resources/loan-calculators`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/resources/compound-interest-calculator`, priority: 0.7, changeFrequency: "monthly" },
  // /tools/debt-payoff-calculator is deliberately absent — it's a permanent
  // redirect to the canonical /resources/debt-payoff-calculator above.
  { url: `${SITE_URL}/tools`, priority: 0.8, changeFrequency: "weekly" },
  { url: `${SITE_URL}/tools/50-30-20-calculator`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/tools/budget-method-quiz`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/compare`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/budgeting-methods`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/budgeting-methods/zero-based`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/budgeting-methods/envelope`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/budgeting-methods/50-30-20`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/budgeting-methods/pay-yourself-first`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/contact`, priority: 0.6, changeFrequency: "monthly" },
  { url: `${SITE_URL}/newsletter`, priority: 0.5, changeFrequency: "monthly" },
  { url: `${SITE_URL}/pricing`, priority: 0.95, changeFrequency: "monthly" },
  { url: `${SITE_URL}/for-coaches`, priority: 0.9, changeFrequency: "monthly" },
  { url: `${SITE_URL}/coaches`, priority: 0.8, changeFrequency: "weekly" },
  { url: `${SITE_URL}/coaches/apply`, priority: 0.6, changeFrequency: "monthly" },
  { url: `${SITE_URL}/coaches/demo`, priority: 0.6, changeFrequency: "monthly" },
  // /coaches/toolkit/kit is deliberately absent — noindex lead-magnet content.
  { url: `${SITE_URL}/coaches/toolkit`, priority: 0.6, changeFrequency: "monthly" },
  { url: `${SITE_URL}/help`, priority: 0.5, changeFrequency: "weekly" },
  { url: `${SITE_URL}/security`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/privacy`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/terms`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/disclaimer`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/dpa`, priority: 0.2, changeFrequency: "yearly" },
  { url: `${SITE_URL}/subprocessors`, priority: 0.2, changeFrequency: "yearly" },
  { url: `${SITE_URL}/cookies`, priority: 0.2, changeFrequency: "yearly" },
] satisfies MetadataRoute.Sitemap).map((r) => ({ ...r, lastModified: STATIC_CONTENT_UPDATED }));

// Competitor comparison pages — derived from the data file so a new entry in
// COMPARISONS is picked up here automatically instead of drifting.
const compareRoutes: MetadataRoute.Sitemap = COMPARISON_SLUGS.map((slug) => ({
  url: `${SITE_URL}/compare/${slug}`,
  priority: 0.8,
  changeFrequency: "monthly" as const,
  lastModified: STATIC_CONTENT_UPDATED,
}));

// Help-center articles — all static, canonical-tagged, keyword-titled pages
// (they were absent from the sitemap entirely until the 2026-07-07 SEO audit).
const helpRoutes: MetadataRoute.Sitemap = ARTICLES.map(({ slug }) => ({
  url: `${SITE_URL}/help/${slug}`,
  priority: 0.6,
  changeFrequency: "monthly" as const,
  lastModified: STATIC_CONTENT_UPDATED,
}));

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let blogRoutes: MetadataRoute.Sitemap = [];

  try {
    const posts: { slug: { current: string }; publishedAt: string | null }[] =
      await client.fetch(
        `*[_type == "post" && ${PUBLISHED_FILTER}] | order(publishedAt desc) { slug, publishedAt }`,
        {},
        // Hourly TTL, not force-cache: the Sanity webhook busts this on
        // publish, but a webhook misfire (secret rotation, dropped delivery)
        // must not freeze the sitemap's blog section forever — and scheduled
        // posts (future publishedAt) only surface via time-based refresh.
        { next: { revalidate: 3600 } }
      );

    blogRoutes = posts.map(({ slug, publishedAt }) => ({
      url: `${SITE_URL}/blog/${slug.current}`,
      lastModified: publishedAt ? new Date(publishedAt) : new Date(),
      priority: 0.7,
      changeFrequency: "monthly" as const,
    }));
  } catch (err) {
    // Sanity unavailable (build-time render or outage) — other routes still
    // generated, but surface the failure so an empty blog section is
    // distinguishable from "no posts".
    log.error("sitemap.blog_routes_failed", { err });
  }

  // Public coach landing pages (/c/[slug]) — only coaches who are approved AND
  // accepting clients, mirroring the page's own robots rule (an accepting
  // coach is indexed; a paused one is noindexed and doesn't belong here).
  let coachRoutes: MetadataRoute.Sitemap = [];
  try {
    const { getEnvAsync } = await import("@/lib/cf-context");
    const env = await getEnvAsync();
    const { results } = await env.DB_CORE
      .prepare(
        "SELECT public_slug, updated_at FROM coach_profiles " +
        "WHERE application_status = 'approved' AND is_accepting_clients = 1 " +
        "AND public_slug IS NOT NULL LIMIT 500",
      )
      .all<{ public_slug: string; updated_at: string | null }>();
    coachRoutes = (results ?? []).map(({ public_slug, updated_at }) => ({
      url: `${SITE_URL}/c/${public_slug}`,
      priority: 0.6,
      changeFrequency: "weekly" as const,
      ...(updated_at ? { lastModified: new Date(updated_at) } : {}),
    }));
  } catch (err) {
    // D1 unavailable (e.g. build-time render) — other routes still generated.
    // Logged so a silent binding/query failure in the worker can't masquerade
    // as "no eligible coaches" (pre-audit this catch swallowed the fact that
    // the shipped sitemap NEVER contained coach pages).
    log.error("sitemap.coach_routes_failed", { err });
  }

  return [...staticRoutes, ...compareRoutes, ...helpRoutes, ...blogRoutes, ...coachRoutes];
}
