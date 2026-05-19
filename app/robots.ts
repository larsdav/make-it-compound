import { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/constants";

export default function robots(): MetadataRoute.Robots {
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
