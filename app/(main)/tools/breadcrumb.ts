import { SITE_URL } from "@/lib/constants";

/**
 * Build a schema.org BreadcrumbList for a /tools page:
 *   Home › Free Tools › <name>
 * `slug` is the path segment under /tools (e.g. "budget-method-quiz").
 * Mirrors app/(main)/resources/breadcrumb.ts for the /resources cluster.
 */
export function toolBreadcrumb(name: string, slug: string) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Free Tools", item: `${SITE_URL}/tools` },
      { "@type": "ListItem", position: 3, name, item: `${SITE_URL}/tools/${slug}` },
    ],
  };
}
