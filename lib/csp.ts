/**
 * Builds a Content-Security-Policy header value.
 *
 * Strategy:
 *  - 'strict-dynamic' lets scripts loaded BY a trusted script (Next.js
 *    framework chunks loaded via SRI integrity= attributes) inherit trust
 *    automatically. Host allowlists are ignored by browsers that honour
 *    strict-dynamic but kept as fallback for older browsers.
 *  - No nonce — the pre-paint inline theme script has been replaced by a
 *    server-rendered `dark` class on <html> (read from the mic-theme cookie
 *    via middleware). This removes the only inline script that required a
 *    nonce, which in turn allows PPR (Partial Prerendering) to be enabled:
 *    Next.js disables PPR whenever it detects 'nonce-{value}' in the CSP.
 *  - SRI (experimental.sri in next.config.ts) bakes integrity= hashes onto
 *    all Next.js-generated <script> tags at build time, replacing nonce-based
 *    trust for framework scripts.
 *  - 'unsafe-inline' is intentionally absent — removing it is the whole point.
 *  - 'unsafe-eval' is kept: Recharts, some Sanity Studio internals, and
 *    Next.js dev mode all require it. Remove post-GA if audit shows it unused.
 */
export function buildCsp(): string {
  // Derive consumer URLs from the same env var the WebSocket client reads, so
  // changing CONSUMER_WORKER_URL in wrangler.jsonc keeps the CSP in sync
  // without a code change. Falls back to the canonical custom domain.
  const consumerHttp = (process.env.CONSUMER_WORKER_URL ?? "https://consumer.makeitcompound.com").replace(/\/$/, "");
  const consumerWss  = consumerHttp.replace(/^https:/, "wss:");

  // Supabase URL is env-specific (prod = vhtgxnhchlbucrkonogx, dev =
  // dkbkxcjoasijpditqrqw). Hardcoding either one breaks auth on the other
  // environment with "Refused to connect" CSP violations. Read it from
  // the same env value the auth client uses so both stay in sync.
  const supabaseHttp = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://vhtgxnhchlbucrkonogx.supabase.co").replace(/\/$/, "");
  const supabaseWss  = supabaseHttp.replace(/^https:/, "wss:");

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'strict-dynamic'",
      "'unsafe-eval'",
      // Fallback allowlist for browsers that don't support strict-dynamic.
      // Under strict-dynamic these are ignored by compliant browsers — they
      // exist so Plaid/Stripe/Cloudflare scripts still load in older browsers.
      "https://cdn.plaid.com",
      "https://js.stripe.com",
      "https://challenges.cloudflare.com",
      "https://static.cloudflare.com",
      "https://static.cloudflareinsights.com",
      "https://assets.calendly.com",
    ],
    "style-src": ["'self'", "'unsafe-inline'"],   // Tailwind + Next critical CSS
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      "https://cdn.sanity.io",
      "https://*.stripe.com",
      "https://assets.calendly.com",
      // Merchant logos — written to transactions.merchant_logo_url during
      // Plaid sync from Plaid Enrich's merchant_intelligence cache or the
      // transaction-level logo_url. Without this, MerchantAvatar falls back
      // to category emojis silently and CSP-violation noise floods the
      // console on /app/transactions.
      "https://plaid-merchant-logos.plaid.com",
      // User + coach avatars served from R2 via the /api/r2/ proxy which
      // streams from the R2 bucket bound to assets.makeitcompound.com (prod)
      // or dev-assets.makeitcompound.com (dev).
      "https://assets.makeitcompound.com",
      "https://dev-assets.makeitcompound.com",
    ],
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
    "connect-src": [
      "'self'",
      supabaseHttp,
      supabaseWss,
      "https://api.stripe.com",
      "https://m.stripe.network",
      "https://q.stripe.com",
      "https://r.stripe.com",
      "https://production.plaid.com",
      "https://development.plaid.com",
      "https://sandbox.plaid.com",
      // Plaid Link SDK also pulls assets + telemetry from cdn.plaid.com
      // and posts events to app.plaid.com — not having these in
      // connect-src silently breaks the Link popup ("Connect a bank"
      // click does nothing because the SDK can't bootstrap its UI).
      "https://cdn.plaid.com",
      "https://app.plaid.com",
      "https://gateway.ai.cloudflare.com",
      consumerHttp,
      consumerWss,
      "https://cloudflareinsights.com",
      "https://calendly.com",
      // Cloudflare Access fronts /admin. When the Access session lapses, Access
      // answers RSC fetches (/admin?_rsc=...) with a 302 to its login host
      // instead of serving the route. Without this, connect-src blocks that
      // cross-origin redirect and the soft navigation fails silently rather
      // than bouncing to the Access login. Mirror of the manifest-src entry.
      "https://makeitcompound.cloudflareaccess.com",
    ],
    "frame-src": [
      "https://js.stripe.com",
      "https://hooks.stripe.com",
      "https://challenges.cloudflare.com",
      "https://cdn.plaid.com",
      "https://link.plaid.com",
      "https://hosted.plaid.com",
      "https://calendly.com",
    ],
    "frame-ancestors": ["'none'"],
    // Service worker (/sw.js). Workers are checked against worker-src first;
    // without this they fall back to script-src, where 'strict-dynamic' ignores
    // 'self' and blocks serviceWorker.register() (not a nonced <script>).
    "worker-src":   ["'self'"],
    "form-action":  ["'self'"],
    "base-uri":     ["'self'"],
    "object-src":   ["'none'"],
    // PWA manifest. Without this it falls back to default-src 'self',
    // which blocks the CF Access redirect that fronts dev.
    // makeitcompound.com — the browser hits /manifest.json, Access
    // redirects to *.cloudflareaccess.com to log in, and the cross-
    // origin redirect violates default-src. Allow Access auth host so
    // the manifest can resolve through the redirect on dev.
    "manifest-src": ["'self'", "https://makeitcompound.cloudflareaccess.com"],
    // CSP violation reporting — browsers POST blocked-resource reports to this
    // same-origin endpoint. `report-uri` is the legacy form (still honored by
    // all browsers); `report-to` is the modern form whose `csp-endpoint` group
    // is declared via the `Reporting-Endpoints` response header set in
    // middleware. Surfaces injection attempts + third-party/policy drift.
    "report-uri": ["/api/csp-report"],
    "report-to": ["csp-endpoint"],
    "upgrade-insecure-requests": [],
  };

  return Object.entries(directives)
    .map(([k, v]) => (v.length === 0 ? k : `${k} ${v.join(" ")}`))
    .join("; ");
}
