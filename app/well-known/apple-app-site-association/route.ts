// iOS Universal Links manifest, reached as
// /.well-known/apple-app-site-association via a rewrite in next.config.ts.
//
// This moved out of public/.well-known/ on 2026-07-23: Apple REQUIRES the
// extensionless file to be served as Content-Type: application/json, but
// OpenNext serves public/ assets from the asset layer where next.config
// headers() rules never apply — so the static file was going out with NO
// Content-Type at all and iOS would silently drop the association. A route
// handler owns its own headers. (assetlinks.json stays a static file — its
// .json extension already yields the right MIME.)
//
// Placeholder to fill before mobile launch (see public/.well-known/README.md):
// replace [PLACEHOLDER:TEAMID] with the Apple Developer Team ID.

const AASA = {
  applinks: {
    apps: [],
    details: [
      {
        appIDs: ["[PLACEHOLDER:TEAMID].com.makeitcompound.app"],
        components: [
          {
            "/": "/auth/m/callback*",
            comment: "Magic-link + OTP callback into the mobile app",
          },
          {
            "/": "/app/*",
            comment: "Deep-link any /app/* URL into the mobile app when installed",
          },
        ],
      },
    ],
  },
  webcredentials: {
    apps: ["[PLACEHOLDER:TEAMID].com.makeitcompound.app"],
  },
};

export function GET(): Response {
  return new Response(JSON.stringify(AASA, null, 2) + "\n", {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
