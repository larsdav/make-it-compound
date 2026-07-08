import { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/constants";

// Evaluate per-request, NOT at build: ENVIRONMENT is a wrangler runtime var
// (unset during `next build`), so a statically-baked robots.txt would bake the
// permissive prod rules into the DEV worker too. Google indexed
// dev.makeitcompound.com and surfaced it for branded queries while prod was
// absent (2026-07-07 SEO audit) — the dev worker must always serve
// disallow-all, decided in the worker where ENVIRONMENT is actually set.
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  // Mirrors lib/prod-guard.ts: "deployed non-prod" = ENVIRONMENT set and not
  // production. Local dev/jest (ENVIRONMENT unset) keeps the permissive rules
  // so nothing changes for local builds or tests.
  const env = process.env.ENVIRONMENT;
  if (env && env !== "production") {
    return {
      rules: [{ userAgent: "*", disallow: "/" }],
    };
  }

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // Block authenticated zones from indexing. /studio is dev-only.
        // /auth/* is the magic-link callback. /api/* must never be crawled.
        disallow: [
          "/app/",
          "/app",
          "/coach/",
          "/coach",
          "/admin/",
          "/admin",
          "/studio",
          "/studio/",
          "/auth/",
          "/api/",
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
