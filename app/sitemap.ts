import { MetadataRoute } from "next";
import { client } from "@/lib/sanity";
import { SITE_URL } from "@/lib/constants";

const staticRoutes: MetadataRoute.Sitemap = [
  { url: SITE_URL, priority: 1.0, changeFrequency: "weekly" },
  { url: `${SITE_URL}/about`, priority: 0.8, changeFrequency: "monthly" },
  { url: `${SITE_URL}/blog`, priority: 0.9, changeFrequency: "daily" },
  { url: `${SITE_URL}/resources`, priority: 0.8, changeFrequency: "weekly" },
  { url: `${SITE_URL}/resources/debt-payoff-calculator`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/resources/rent-vs-buy`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/resources/loan-calculators`, priority: 0.7, changeFrequency: "monthly" },
  { url: `${SITE_URL}/contact`, priority: 0.6, changeFrequency: "monthly" },
  { url: `${SITE_URL}/newsletter`, priority: 0.5, changeFrequency: "monthly" },
  { url: `${SITE_URL}/pricing`, priority: 0.95, changeFrequency: "monthly" },
  { url: `${SITE_URL}/for-coaches`, priority: 0.9, changeFrequency: "monthly" },
  { url: `${SITE_URL}/coaches/apply`, priority: 0.6, changeFrequency: "monthly" },
  { url: `${SITE_URL}/privacy`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/terms`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/disclaimer`, priority: 0.3, changeFrequency: "yearly" },
  { url: `${SITE_URL}/cookies`, priority: 0.2, changeFrequency: "yearly" },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let blogRoutes: MetadataRoute.Sitemap = [];

  try {
    const posts: { slug: { current: string }; publishedAt: string | null }[] =
      await client.fetch(
        `*[_type == "post"] | order(publishedAt desc) { slug, publishedAt }`,
        {},
        { cache: 'force-cache' }
      );

    blogRoutes = posts.map(({ slug, publishedAt }) => ({
      url: `${SITE_URL}/blog/${slug.current}`,
      lastModified: publishedAt ? new Date(publishedAt) : new Date(),
      priority: 0.7,
      changeFrequency: "monthly" as const,
    }));
  } catch {
    // Sanity unavailable at build time — static routes still generated
  }

  return [...staticRoutes, ...blogRoutes];
}
