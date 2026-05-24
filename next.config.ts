import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";

/**
 * Security headers applied to every route.
 *
 * CSP is intentionally absent here — it is set per-request in middleware.ts
 * using a per-request nonce so `'unsafe-inline'` can be dropped from
 * script-src in favour of `'nonce-{value}' 'strict-dynamic'`.
 * See lib/csp.ts for the CSP builder.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  // Strict-Transport-Security — 2 years, includeSubdomains, preload-ready.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // Cross-origin isolation. COOP prevents popup-window opener access from
  // cross-origin pages (Spectre mitigation, helpful for any future
  // SharedArrayBuffer use). CORP blocks cross-origin embedders from loading
  // our content as a resource — same-site allows our own subdomains.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-site" },
];

/**
 * Cache strategy:
 *   /api/*           — never cache. Financial data is per-user and time-sensitive.
 *                      `private` forbids any shared cache (CDN/proxy) from storing
 *                      the response; `no-store` forbids the browser from doing so.
 *   /_next/static/*  — Next.js already sets `public, max-age=31536000, immutable`
 *                      by default (content-hashed filenames). We reaffirm here so
 *                      a downstream CDN can't downgrade it.
 *   /images/*        — static marketing images. Long-cache + immutable lookup
 *                      because filenames are stable; busted by changing the path
 *                      when content changes.
 */
const noStore = [
  { key: "Cache-Control", value: "private, no-store, no-cache, must-revalidate, max-age=0" },
  { key: "Pragma",        value: "no-cache" },
];

const longLivedImmutable = [
  { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
];

// Favicon / app icons — content changes rarely; 1-day TTL lets CDN and
// browsers cache aggressively while still picking up changes after a deploy.
const iconCache = [
  { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
];

// Marketing page HTML — safe to cache at the CDN for a short window since
// none of these pages carry user-specific data. 5-minute s-maxage means a
// Cloudflare edge serves the cached copy; stale-while-revalidate lets it
// serve stale while quietly refreshing in the background (up to 1 hour).
const marketingCache = [
  { key: "Cache-Control", value: "public, s-maxage=300, stale-while-revalidate=3600" },
];

const nextConfig: NextConfig = {
  experimental: {
    // View Transitions API — Next wraps client navigations in
    // `document.startViewTransition()` when supported (Chrome/Edge 111+,
    // Safari 18+). Smooths the route swap with a built-in cross-fade and
    // unlocks named-element morphing via CSS view-transition-name.
    // Gracefully degrades to instant navigation when unsupported.
    viewTransition: true,
  },
  // Stable Server Action IDs across deploys.
  //
  // Next.js reads `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` directly from the
  // process env at build time — no config option, just set the env var.
  // Without a stable value, each build generates a fresh key and the
  // resulting action IDs change, so an open browser tab loaded against a
  // previous deploy hits "Failed to find Server Action XXXX" on its next
  // submit. The key must be a 32-byte hex string and MUST agree between
  // the build environment (CI / local) and the worker runtime env var.
  // Rotate only on a security incident — a routine rotation breaks open
  // tabs the same way no key at all does.
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
      },
    ],
    formats: ["image/avif", "image/webp"],
    // Pre-generated breakpoints — narrower set than the Next default (which
    // generates 7 variants per image). Trims build time and CDN storage.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes:  [16, 32, 64, 96, 128, 256, 384],
    minimumCacheTTL: 60 * 60 * 24 * 30, // 30 days
  },
  compress: true,
  poweredByHeader: false,
  async headers() {
    return [
      // Security headers everywhere.
      { source: "/(.*)",           headers: securityHeaders },
      // Financial / API surface — no caching anywhere.
      { source: "/api/:path*",     headers: noStore },
      // Long-lived statics. _next/static is hashed; images live under stable paths
      // and should be re-uploaded under a new filename to bust the cache.
      { source: "/_next/static/:path*", headers: longLivedImmutable },
      { source: "/images/:path*",       headers: longLivedImmutable },
      // Icons served by Next.js App Router file conventions.
      { source: "/favicon.ico",         headers: iconCache },
      { source: "/icon.jpg",            headers: iconCache },
      { source: "/apple-icon.jpg",      headers: iconCache },
      // Marketing pages — no user data, safe for a short CDN cache.
      { source: "/",                    headers: marketingCache },
      { source: "/(about|pricing|resources|courses|work-with-me|book|for-coaches|cookies)", headers: marketingCache },
      { source: "/blog/:path*",         headers: marketingCache },
      { source: "/coaches/apply",       headers: marketingCache },
      // iOS Universal Links + Android App Links manifests. Must be served
      // as application/json — Apple is strict about the MIME on the
      // extensionless apple-app-site-association file and the OS will
      // silently fail to register the association otherwise. One-hour
      // cache lets iOS/Android refresh on install or app upgrade without
      // hammering the CDN.
      {
        source: "/.well-known/apple-app-site-association",
        headers: [
          { key: "Content-Type",  value: "application/json" },
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      {
        source: "/.well-known/assetlinks.json",
        headers: [
          { key: "Content-Type",  value: "application/json" },
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
    ];
  },
};

// Required by @opennextjs/cloudflare for `next dev` ONLY.
// Calling this during `next build` triggers wrangler's remote-bindings
// proxy (getPlatformProxy), which is dev-only behaviour. Gate strictly on
// dev mode. `experimental.remoteBindings: true` makes local dev resolve
// D1 / KV / Vectorize / AI / Queues against the REAL production bindings
// instead of empty local stubs — required because we never seed local D1.
// In dev, kick off OpenNext's Cloudflare binding init. This is fire-and-
// forget — the first request or two after server start may race with init
// completion. Middleware + library code that calls getCloudflareContext
// gracefully degrades when init isn't ready (try/catch + soft skip), so
// the worst case is one degraded request, not a 500.
//
// `remoteBindings: true` + `"remote": true` per binding in wrangler.jsonc
// makes local dev hit the REAL production D1/KV/Queues/Vectorize/AI.
if (process.env.NODE_ENV !== "production") {
  import("@opennextjs/cloudflare").then((m) =>
    m.initOpenNextCloudflareForDev({ remoteBindings: true }),
  );
}

// Bundle analysis — `ANALYZE=true npm run build` writes an interactive
// treemap to .next/analyze/*.html. Disabled by default so normal builds
// don't pay the overhead. See CLAUDE.md "Bundle size baseline" for the
// recorded baseline numbers.
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
  openAnalyzer: false,
});

export default withSentryConfig(withBundleAnalyzer(nextConfig), {
  // See https://www.npmjs.com/package/@sentry/webpack-plugin#options
  org:     "make-it-compound",
  project: "javascript-nextjs",

  // Quiet build logs everywhere. Sentry's default chatter adds ~30s and
  // shows "no auth token" warnings that aren't actionable.
  silent: true,

  // Don't phone home with build metrics. Sentry's own telemetry pings
  // (separate from our error reporting) add three network calls per build
  // — Node, Edge, Client — which contributed to a build timeout in CI.
  telemetry: false,

  // Source map upload only works when SENTRY_AUTH_TOKEN is set. Without
  // it the plugin does nothing useful; opt out so we don't pay the plugin
  // cost in CI where we don't set the token today.
  sourcemaps: {
    disable: !process.env.SENTRY_AUTH_TOKEN,
  },

  // Smaller, faster builds. The "wider" upload bundles extra client files
  // for prettier stack traces but adds 30-90s to CI runs — skip it.
  widenClientFileUpload: false,

  webpack: {
    // We're on Cloudflare Workers, not Vercel — skip Vercel cron
    // instrumentation. (Our cron monitoring lives on the consumer worker.)
    automaticVercelMonitors: false,
    // Disable Sentry's React component annotation — adds wrapper code to
    // every component and we don't use the feature.
    reactComponentAnnotation: { enabled: false },
    // Tree-shake Sentry debug logging out of production bundles.
    treeshake: {
      removeDebugLogging: true,
    },
  },

  // tunnelRoute deliberately NOT set — adds Worker CPU on every browser
  // request to proxy Sentry POSTs. Only worth it if ad-blockers are
  // suppressing client errors in volume; revisit if Sentry shows a gap.
});
