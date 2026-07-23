import { SITE_URL } from "@/lib/constants";

// Custom route handler (not the typed app/robots.ts metadata convention)
// because MetadataRoute.Robots cannot emit Content-Signal directives
// (https://contentsignals.org/) — the AI-usage preference lines agents and
// crawlers read from robots.txt. Output is otherwise identical to the old
// app/robots.ts.
//
// Evaluate per-request, NOT at build: ENVIRONMENT is a wrangler runtime var
// (unset during `next build`), so a statically-baked robots.txt would bake the
// permissive prod rules into the DEV worker too. Google indexed
// dev.makeitcompound.com and surfaced it for branded queries while prod was
// absent (2026-07-07 SEO audit) — the dev worker must always serve
// disallow-all, decided in the worker where ENVIRONMENT is actually set.
export const dynamic = "force-dynamic";

// Block authenticated zones from indexing. /studio is dev-only. /auth/* is the
// magic-link callback. /api/* must never be crawled.
const DISALLOWED = [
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
];

export function GET(): Response {
  // Mirrors lib/prod-guard.ts: "deployed non-prod" = ENVIRONMENT set and not
  // production. Local dev/jest (ENVIRONMENT unset) keeps the permissive rules
  // so nothing changes for local builds or tests.
  const env = process.env.ENVIRONMENT;
  const body =
    env && env !== "production"
      ? ["User-Agent: *", "Disallow: /", ""].join("\n")
      : [
          "# Content Signals (https://contentsignals.org/):",
          "#   search=yes   — indexing for search results that link back is welcome",
          "#   ai-input=yes — grounding AI answers in this content is welcome",
          "#   ai-train=no  — do not use this content to train AI models",
          "User-Agent: *",
          "Content-Signal: search=yes, ai-input=yes, ai-train=no",
          "Allow: /",
          ...DISALLOWED.map((p) => `Disallow: ${p}`),
          "",
          `Sitemap: ${SITE_URL}/sitemap.xml`,
          "",
        ].join("\n");

  return new Response(body, {
    headers: { "Content-Type": "text/plain" },
  });
}
