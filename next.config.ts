// withSentryConfig from @sentry/nextjs is intentionally NOT used here.
// The main worker runs on Cloudflare Workers via OpenNext, where bundling
// @sentry/nextjs drags @sentry/node + @opentelemetry/* into the worker
// (esbuild can't resolve their Node-only imports — os, util, perf_hooks,
// child_process). Sentry on the main worker is re-introduced by wrapping
// the OpenNext output with `withSentry` from @sentry/cloudflare at the
// worker entry point — see worker-entry.mjs.
import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

/**
 * Security headers applied to every route.
 *
 * CSP is set per-request in middleware.ts via lib/csp.ts. It uses
 * 'strict-dynamic' + SRI integrity hashes (experimental.sri below) rather
 * than a per-request nonce — removing the nonce is what allows PPR to be
 * enabled (Next.js disables PPR when it detects 'nonce-{value}' in the CSP).
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // "0" disables the legacy XSS auditor per current guidance — the auditor
  // itself enabled exfiltration bugs in old browsers; CSP is the real defense.
  { key: "X-XSS-Protection", value: "0" },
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

// Homepage HTML — its ISR window is `revalidate = 3600` (app/(main)/page.tsx).
// While "/" rendered DYNAMICALLY (2026-05-20 → 2026-08-01, the PaddleRetain
// headers() bug) this rule was what the response actually carried, and the
// shared `marketingCache` above wrongly pinned it to s-maxage=300. Now that
// "/" is ISR again, OpenNext emits an age-computed Cache-Control
// (s-maxage=<remaining window>) that supersedes this rule on cache-served
// responses — this value is the fallback if the route ever goes dynamic
// again, so keep it matching the page's revalidate. Do NOT reuse for
// /coaches or /c/[slug] — those are deliberately 300s (see the comment in
// app/(main)/c/[slug]/page.tsx).
const homeCache = [
  { key: "Cache-Control", value: "public, s-maxage=3600, stale-while-revalidate=86400" },
];

// Agent-discovery Link header (RFC 8288) on the homepage — points AI agents at
// the machine-readable entry points. All relation types are IANA-registered
// (api-catalog: RFC 9727; status/service-doc: RFC 8631; terms-of-service/
// privacy-policy: RFC 6903). The catalog itself is the static file
// public/.well-known/api-catalog (content-type forced below).
const agentDiscoveryLink = [
  {
    key: "Link",
    value: [
      '</.well-known/api-catalog>; rel="api-catalog"',
      '</help>; rel="help"',
      '</terms>; rel="terms-of-service"',
      '</privacy>; rel="privacy-policy"',
      '<https://status.makeitcompound.com>; rel="status"',
    ].join(", "),
  },
];

const nextConfig: NextConfig = {
  // PPR (cacheComponents) is intentionally disabled. Next 16.2.6 enables it
  // by default but it forbids `export const dynamic = "force-dynamic"` on 9+
  // routes and requires every out-of-Suspense cookies()/headers()/D1 read to
  // be wrapped — an app-wide migration tracked separately.
  cacheComponents: false,
  experimental: {
    // SRI: Next.js computes sha384 integrity= hashes for all framework-
    // generated <script> tags at build time and bakes them into the HTML.
    // Combined with 'strict-dynamic' in the CSP this replaces the old nonce
    // approach — no per-request inline script token needed.
    sri: { algorithm: "sha384" },
  },
  // Stable Server Action IDs across deploys.
  //
  // Next.js reads `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` directly from the
  // process env at build time — no config option, just set the env var.
  // Without a stable value, each build generates a fresh key and the
  // resulting action IDs change, so an open browser tab loaded against a
  // previous deploy hits "Failed to find Server Action XXXX" on its next
  // submit. The key MUST agree between the build environment (CI / local)
  // and the worker runtime env var.
  //
  // FORMAT: Next.js base64-DECODES this value (`atob` in
  // next/dist/server/app-render/encryption-utils.js) and imports it as a
  // raw AES-GCM key, so it must be a base64-encoded 32-byte (256-bit) value
  // — generate with `openssl rand -base64 32` (~44 chars, trailing `=`).
  // Do NOT use a 64-char hex string: hex chars are valid base64, so it
  // decodes to 48 bytes (384 bits) and `crypto.subtle.importKey` throws
  // `DataError: Imported AES key length must be 128, 192, or 256 bits but
  // provided 384` at render time on any page with a closure-binding Server
  // Action (cause of the 2026-06-11 /admin/coaches/[coachId] render error).
  //
  // Rotate only on a security incident — a routine rotation breaks open
  // tabs the same way no key at all does.
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
      },
      {
        protocol: "https",
        hostname: "assets.makeitcompound.com",
      },
      {
        protocol: "https",
        hostname: "dev-assets.makeitcompound.com",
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
      // Marketing + static public pages — no user data (verified: nothing under
      // app/(main) reads the session server-side), safe for a short CDN cache.
      { source: "/",                    headers: [...homeCache, ...agentDiscoveryLink] },
      { source: "/(about|pricing|resources|for-coaches|cookies|privacy|terms|disclaimer|contact|thank-you|unsubscribed|help|newsletter|security|subprocessors|dpa|delete-account|compare|coaches|budgeting-methods)", headers: marketingCache },
      { source: "/blog/:path*",         headers: marketingCache },
      { source: "/help/:path*",         headers: marketingCache },
      { source: "/resources/:path*",    headers: marketingCache },
      { source: "/compare/:path*",      headers: marketingCache },
      { source: "/budgeting-methods/:path*", headers: marketingCache },
      // Public, indexable coach landing pages (/c/<slug>) — acquisition surface.
      { source: "/c/:path*",            headers: marketingCache },
      { source: "/coaches/apply",       headers: marketingCache },
      { source: "/coaches/demo",        headers: marketingCache },
      // NOTE (2026-07-23): do NOT add headers() rules for public/ static
      // assets — OpenNext serves public/ files from the Cloudflare asset layer
      // where these rules never apply (verified live: the old Content-Type
      // rules for the .well-known files were silently inert). Extensionless
      // well-known files that need an explicit MIME are served by route
      // handlers under app/well-known/* via the rewrites() below; files with a
      // real extension (assetlinks.json) get the right MIME from the asset
      // layer's extension mapping and can stay in public/.
    ];
  },
  async rewrites() {
    return [
      // Extensionless well-known files that must carry an explicit
      // Content-Type — served by route handlers (which own their headers)
      // because the public/ asset layer sends them with none. apple-app-site-
      // association MUST be application/json or iOS silently drops the
      // Universal Links association; api-catalog is RFC 9727 linkset+json.
      {
        source: "/.well-known/apple-app-site-association",
        destination: "/well-known/apple-app-site-association",
      },
      {
        source: "/.well-known/api-catalog",
        destination: "/well-known/api-catalog",
      },
    ];
  },
};

// Required by @opennextjs/cloudflare for `next dev` ONLY — must be called
// synchronously at module load so it runs before any getCloudflareContext
// call. `remoteBindings: true` + `"remote": true` per binding in
// wrangler.jsonc makes local dev hit the REAL production D1/KV/Queues/
// Vectorize/AI instead of empty local stubs.
if (process.env.NODE_ENV !== "production") {
  // Called without await per the OpenNext docs — but that makes a failure here
  // a silent floating rejection, and the only symptom is `getCloudflareContext`
  // later throwing the misleading "you didn't call initOpenNextCloudflareForDev"
  // message (it has, but the wrangler getPlatformProxy setup never completed).
  // `remoteBindings: true` opens a connection to the REAL prod D1/KV/Queues/AI,
  // so this rejects when offline, missing Cloudflare auth, or behind a VPN
  // (ProtonVPN) that blocks wrangler. Catch + log so the real cause surfaces.
  initOpenNextCloudflareForDev({ remoteBindings: true }).catch((err) => {
    console.error(
      "[opennext] initOpenNextCloudflareForDev failed — Cloudflare context will be " +
        "unavailable in dev (getCloudflareContext will throw). Likely wrangler " +
        "auth/network/VPN. Root cause:",
      err,
    );
  });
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
