import { SITE_URL } from "@/lib/constants";

/**
 * Build a schema.org BreadcrumbList for a method landing page:
 *   Home › Budgeting Methods › <name>
 * `slug` is the path segment under /budgeting-methods (e.g. "zero-based").
 */
export function methodBreadcrumb(name: string, slug: string) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Budgeting Methods", item: `${SITE_URL}/budgeting-methods` },
      { "@type": "ListItem", position: 3, name, item: `${SITE_URL}/budgeting-methods/${slug}` },
    ],
  };
}
