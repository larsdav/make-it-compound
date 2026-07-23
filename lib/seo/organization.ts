/**
 * Canonical Organization JSON-LD node — the ONE definition of the brand
 * entity for structured data. Before this existed, the homepage and /about
 * each hardcoded their own Organization block with divergent descriptions,
 * a hardcoded production domain, no logo (required for Google's logo/
 * knowledge-panel rich result), and sameAs URLs that didn't match the real
 * social profiles in SOCIAL_LINKS (a Knowledge Graph mismatch risk).
 *
 * Use ORGANIZATION_JSONLD for full Organization blocks and PUBLISHER_JSONLD
 * for `publisher` sub-nodes (Article/BlogPosting), which Google wants to
 * carry a logo too.
 */

import { SITE_URL, SOCIAL_LINKS } from "@/lib/constants";

/** Absolute URL required; 512×512 PNG satisfies the ≥112×112 minimum. */
const LOGO_URL = `${SITE_URL}/icon-512.png`;

const SAME_AS = Object.values(SOCIAL_LINKS).filter((url) => url !== "");

export const ORGANIZATION_JSONLD = {
  "@type": "Organization",
  name: "Make It Compound",
  url: SITE_URL,
  logo: LOGO_URL,
  description:
    "Compound is the budgeting app built for financial coaches, advisors, and planners.",
  sameAs: SAME_AS,
} as const;

/** Minimal publisher node for Article/BlogPosting `publisher` fields. */
export const PUBLISHER_JSONLD = {
  "@type": "Organization",
  name: "Make It Compound",
  url: SITE_URL,
  logo: LOGO_URL,
} as const;
