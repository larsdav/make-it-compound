import { SITE_URL } from "@/lib/constants";

/**
 * Build a schema.org BreadcrumbList for a resource/tool page:
 *   Home › Resources › <name>
 * `slug` is the path segment under /resources (e.g. "rent-vs-buy").
 */
export function resourceBreadcrumb(name: string, slug: string) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Resources", item: `${SITE_URL}/resources` },
      { "@type": "ListItem", position: 3, name, item: `${SITE_URL}/resources/${slug}` },
    ],
  };
}
