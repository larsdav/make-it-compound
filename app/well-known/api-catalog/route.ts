// RFC 9727 API catalog, reached as /.well-known/api-catalog via a rewrite in
// next.config.ts. This is a route handler (not a public/ static file) because
// OpenNext serves public/ assets directly from the asset layer, where
// next.config headers() rules never apply — an extensionless static file goes
// out with NO Content-Type, and the RFC requires application/linkset+json
// (discovered live 2026-07-23; same root cause as the apple-app-site-association
// MIME fix next door).
//
// Content notes: /api/* is a first-party authenticated API for Compound's own
// web/mobile clients — there is no public OpenAPI, so no `service-desc`
// relation. Don't invent one. Shape pinned by
// __tests__/app/agent-discovery.test.ts.

const CATALOG = {
  linkset: [
    {
      anchor: "https://makeitcompound.com/api/",
      "service-doc": [
        {
          href: "https://makeitcompound.com/help",
          type: "text/html",
          title:
            "Make It Compound help center. The /api/* surface is a first-party authenticated API for Compound's own web and mobile clients; there is no public/third-party API.",
        },
      ],
      status: [
        {
          href: "https://status.makeitcompound.com",
          type: "text/html",
          title: "Make It Compound service status",
        },
      ],
    },
  ],
};

export function GET(): Response {
  return new Response(JSON.stringify(CATALOG, null, 2) + "\n", {
    headers: {
      "Content-Type": "application/linkset+json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
