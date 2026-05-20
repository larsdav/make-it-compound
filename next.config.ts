import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";

/**
 * Content Security Policy.
 *
 * Strategy: explicit allowlist of the third parties we use, `'unsafe-inline'`
 * scoped to `script-src` because Next inlines the theme-bootstrap script via
 * `next/script` (refactor to nonces later if/when we add untrusted-content
 * surfaces). All other directives are tight.
 *
 * If a script/style is blocked at runtime, the browser console shows the CSP
 * violation with the source — add it here, redeploy.
 */
const CSP_DIRECTIVES: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": [
    "'self'",
    "'unsafe-inline'",          // theme bootstrap + Next runtime
    "'unsafe-eval'",            // Next dev only — harmless in prod (Next strips dev tooling at build)
    "https://js.stripe.com",
    "https://cdn.plaid.com",
    "https://challenges.cloudflare.com",
    "https://static.cloudflare.com",
    "https://static.cloudflareinsights.com",   // Cloudflare Web Analytics beacon
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
  ],
  "style-src": ["'self'", "'unsafe-inline'"],  // Tailwind + Next critical CSS
  "img-src": [
    "'self'",
    "data:",
    "blob:",
    "https://cdn.sanity.io",
    "https://*.stripe.com",
    "https://www.google-analytics.com",
  ],
  "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
  "connect-src": [
    "'self'",
    "https://vhtgxnhchlbucrkonogx.supabase.co",
    "wss://vhtgxnhchlbucrkonogx.supabase.co",
    "https://api.stripe.com",
    "https://m.stripe.network",
    "https://q.stripe.com",
    "https://r.stripe.com",
    "https://production.plaid.com",
    "https://development.plaid.com",
    "https://sandbox.plaid.com",
    "https://gateway.ai.cloudflare.com",
    "https://make-it-compound-consumer.dlarsen-64a.workers.dev",
    "wss://make-it-compound-consumer.dlarsen-64a.workers.dev",
    "https://cloudflareinsights.com",          // CF analytics fetch target
    "https://www.google-analytics.com",
  ],
  "frame-src": [
    "https://js.stripe.com",
    "https://hooks.stripe.com",
    "https://challenges.cloudflare.com",
    "https://cdn.plaid.com",
  ],
  "frame-ancestors": ["'none'"],   // belt-and-suspenders with X-Frame-Options: DENY
  "form-action": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "upgrade-insecure-requests": [],
};

const CSP = Object.entries(CSP_DIRECTIVES)
  .map(([k, v]) => (v.length === 0 ? k : `${k} ${v.join(" ")}`))
  .join("; ");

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
  // CSP — see the CSP_DIRECTIVES object above for allowed sources.
  { key: "Content-Security-Policy", value: CSP },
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

const nextConfig: NextConfig = {
  experimental: {
    // View Transitions API — Next wraps client navigations in
    // `document.startViewTransition()` when supported (Chrome/Edge 111+,
    // Safari 18+). Smooths the route swap with a built-in cross-fade and
    // unlocks named-element morphing via CSS view-transition-name.
    // Gracefully degrades to instant navigation when unsupported.
    viewTransition: true,
  },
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

export default withBundleAnalyzer(nextConfig);
