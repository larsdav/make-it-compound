/**
 * Builds a Content-Security-Policy header value.
 *
 * Strategy:
 *  - 'strict-dynamic' lets a trusted root script transitively trust the
 *    scripts it loads. Host allowlists are ignored by browsers that honour
 *    strict-dynamic but kept as a fallback for older browsers.
 *  - PER-REQUEST NONCE is the trust root for Next.js framework scripts.
 *    Next reads the nonce out of the `script-src` directive on the INCOMING
 *    request's CSP header and stamps `nonce="…"` onto every <script> tag it
 *    renders — on BOTH statically-prerendered and dynamically-rendered pages.
 *    The nonce MUST therefore be set on `request.headers` in middleware (not
 *    only the response) — see applyCsp() there.
 *
 *    HISTORY: a "no-nonce, rely on SRI" variant was shipped to unlock PPR
 *    (Next disables PPR when it sees 'nonce-…' in the CSP). It broke the
 *    entire /app/* surface in prod: `experimental.sri` only emits integrity=
 *    on STATIC output, so dynamically-rendered pages (all of /app/*) shipped
 *    script tags with neither nonce nor integrity and 'strict-dynamic' blocked
 *    every chunk. PPR is off anyway (cacheComponents:false in next.config.ts),
 *    so the nonce was restored. Do NOT remove the nonce again while any
 *    /app/* route renders dynamically.
 *  - SRI (experimental.sri in next.config.ts) is kept as belt-and-suspenders:
 *    where Next emits integrity= (static output) it adds a second trust path;
 *    where it doesn't, the nonce covers it.
 *  - 'unsafe-inline' is intentionally absent — removing it is the whole point.
 *  - 'unsafe-eval' is kept: Recharts, some Sanity Studio internals, and
 *    Next.js dev mode all require it. Remove post-GA if audit shows it unused.
 *
 * @param nonce Per-request base64 nonce. When provided it is added to
 *   script-src as 'nonce-<value>'. Omitted only by callers that don't render
 *   Next scripts (none today) — always pass it for portal HTML.
 */
export function buildCsp(nonce?: string): string {
  return buildCspInternal({ nonce });
}

/**
 * Nonce-free CSP for the static marketing zone (app/(main) minus the
 * D1-backed/UGC surfaces — see isMarketingCspPath below).
 *
 * WHY IT EXISTS: the per-request nonce in the request CSP header is what
 * forces EVERY matched route into per-request dynamic rendering (Next reads
 * the nonce during render → per-request entropy → no static/ISR). That cost
 * is necessary for /app|/coach|/admin (dynamic anyway, session-bearing) but
 * was silently defeating the `revalidate` ISR declared on marketing pages
 * and inflating TTFB on every crawler hit (2026-07-07 SEO audit).
 *
 * TRUST MODEL TRADEOFF: without a nonce there is no strict-dynamic trust
 * root, so this variant swaps to the classic compatible policy —
 * script-src 'self' 'unsafe-inline' + the third-party host allowlist
 * ('strict-dynamic' must be dropped too: browsers ignore 'unsafe-inline'
 * when strict-dynamic/nonce/hash are present). That is a weaker policy,
 * accepted ONLY for the static marketing zone: those pages render no
 * session data and no free-form user-generated content (coach BIOS on
 * /c/[slug] and the /r/[code] referral handler deliberately KEEP the nonce
 * CSP — they're per-request dynamic regardless, so the strong policy costs
 * them nothing; /signup is force-dynamic on the nonce tier for the same
 * reason). CRITICAL INVARIANT: any route that can serve a PRERENDERED body
 * must be on this marketing policy — a nonce'd response CSP over a cached
 * static body advertises a nonce the body's script tags don't carry, and
 * strict-dynamic then blocks every script on the page. All non-script-src
 * directives are identical to the portal CSP.
 */
export function buildMarketingCsp(): string {
  return buildCspInternal({ marketing: true });
}

/** Static marketing zone — the app/(main) routes that carry no session data
 *  and no user-generated content. These get the nonce-FREE marketing CSP
 *  (buildMarketingCsp above) and, critically, NO nonce on the forwarded
 *  request header in middleware — the request-header nonce is what forces
 *  per-request dynamic rendering, which was silently defeating the
 *  `revalidate` ISR these pages declare and inflating TTFB on every crawler
 *  hit (2026-07-07 SEO audit). Deliberately EXCLUDED (they keep the strong
 *  nonce CSP because they are per-request dynamic anyway, and /c renders
 *  coach-authored bios): /c/[slug], /r/[code], /signup (force-dynamic — the
 *  signups kill-switch + invite-cookie flow stay request-time), and every
 *  other non-(main) surface (/checkout, /share, auth, portal). /coaches
 *  (directory) and /thank-you ARE in the static set: both prerender (coaches
 *  is ISR revalidate=300 with a build-safe D1 try/catch).
 *
 *  CRITICAL INVARIANT: any route that can serve a PRERENDERED body must
 *  classify as marketing here — a nonce'd response CSP over a cached static
 *  body advertises a nonce the body's script tags don't carry, and
 *  'strict-dynamic' then blocks EVERY script on the page (dead hydration,
 *  dead forms). That is exactly what shipped broken on /coaches/toolkit and
 *  /tools/* on 2026-07-09: both sections were added after the 2026-07-07 CSP
 *  split and never added to this list. The guard test
 *  (__tests__/lib/csp-marketing-zone.test.ts) now walks app/(main) and fails
 *  when a page is neither classified here nor in its frozen nonce-tier
 *  exception list — keep both in sync when adding marketing pages. */
const MARKETING_EXACT = new Set([
  "/", "/about", "/contact", "/cookies", "/delete-account", "/disclaimer",
  "/dpa", "/for-coaches", "/newsletter", "/pricing", "/privacy", "/security",
  "/subprocessors", "/terms", "/coaches", "/coaches/apply", "/coaches/demo",
  "/thank-you",
]);
const MARKETING_PREFIXES = [
  "/blog", "/help", "/resources", "/compare", "/budgeting-methods",
  // Free calculator/quiz tool pages — fully static, client-side interactivity.
  "/tools",
  // Coach lead-magnet landing page + its ungated kit content page.
  "/coaches/toolkit",
];

export function isMarketingCspPath(pathname: string): boolean {
  return (
    MARKETING_EXACT.has(pathname) ||
    MARKETING_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  );
}

function buildCspInternal({ nonce, marketing }: { nonce?: string; marketing?: boolean }): string {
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
      // Per-request nonce is the trust root under strict-dynamic. First so it
      // reads cleanly; Next.js parses 'nonce-…' out of this directive.
      // The marketing variant has no nonce, so it drops strict-dynamic and
      // relies on 'self' + 'unsafe-inline' + the host allowlist below.
      ...(nonce ? [`'nonce-${nonce}'`] : []),
      ...(marketing ? ["'self'", "'unsafe-inline'"] : ["'strict-dynamic'"]),
      "'unsafe-eval'",
      // Fallback allowlist for browsers that don't support strict-dynamic.
      // Under strict-dynamic these are ignored by compliant browsers — they
      // exist so Plaid/Paddle/Cloudflare scripts still load in older browsers.
      "https://cdn.plaid.com",
      // Paddle.js — /checkout (Paddle Billing overlay) + site-wide Paddle Retain
      // (loaded beforeInteractive in app/layout.tsx, initialized by
      // components/billing/PaddleScript on the homepage + /app portal). Next
      // nonces the beforeInteractive tag so strict-dynamic permits it; this host
      // entry is the older-browser fallback.
      "https://cdn.paddle.com",
      // Paddle Retain / ProfitWell engagement snippet (app/layout.tsx) loads
      // public.profitwell.com/js/profitwell.js. Nonce-trusted under
      // strict-dynamic; this host is the older-browser fallback.
      "https://public.profitwell.com",
      "https://challenges.cloudflare.com",
      "https://static.cloudflare.com",
      "https://static.cloudflareinsights.com",
      "https://assets.calendly.com",
      // Cal.com embed loader (app.cal.com/embed/embed.js) — the coach
      // booking scheduler alternative to Calendly. See components/coach/
      // SchedulerEmbed.tsx. Nonced under strict-dynamic; host is the fallback.
      "https://app.cal.com",
      // HubSpot Conversations chat widget (components/marketing/HubSpotChat,
      // marketing zone only). The hs-scripts loader pulls a chain of
      // secondary scripts from these families (hublet-prefixed, e.g.
      // js-na2.*) — wildcards keep the list hublet-proof. The marketing CSP
      // has no strict-dynamic, so these hosts are load-bearing there, not
      // just an older-browser fallback.
      "https://*.hs-scripts.com",
      "https://*.hs-analytics.net",
      "https://*.hs-banner.com",
      "https://*.hsadspixel.net",
      "https://*.hscollectedforms.net",
      "https://*.usemessages.com",
      "https://static.hsappstatic.net",
    ],
    // Tailwind + Next critical CSS + Paddle.js injected overlay styles.
    "style-src": ["'self'", "'unsafe-inline'", "https://*.paddle.com"],
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      "https://cdn.sanity.io",
      "https://assets.calendly.com",
      // Merchant logos — written to transactions.merchant_logo_url during
      // Plaid sync from Plaid Enrich's merchant_intelligence cache or the
      // transaction-level logo_url. Without this, MerchantAvatar falls back
      // to category emojis silently and CSP-violation noise floods the
      // console on /app/transactions.
      "https://plaid-merchant-logos.plaid.com",
      // Paddle checkout overlay assets/logos.
      "https://*.paddle.com",
      // ProfitWell/Retain in-app intervention assets.
      "https://*.profitwell.com",
      // User + coach avatars served from R2 via the /api/r2/ proxy which
      // streams from the R2 bucket bound to assets.makeitcompound.com (prod)
      // or dev-assets.makeitcompound.com (dev).
      "https://assets.makeitcompound.com",
      "https://dev-assets.makeitcompound.com",
      // HubSpot chat widget assets — agent avatars, attachments, tracking
      // pixels (usercontent CDNs vary by hublet/account age). hsforms.com:
      // the loader's collected-forms module fires a counters.gif there
      // (caught live by /api/csp-report on 2026-07-13).
      "https://*.hubspot.com",
      "https://*.hubspotusercontent-na2.net",
      "https://*.hubusercontent.com",
      "https://*.hsforms.com",
      "https://static.hsappstatic.net",
    ],
    // static.hsappstatic.net: HubSpot chat-launcher fonts injected into the
    // host page (the chat window itself is an iframe with its own CSP).
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com", "https://static.hsappstatic.net"],
    "connect-src": [
      "'self'",
      supabaseHttp,
      supabaseWss,
      // Paddle.js → Paddle checkout/API (cdn.paddle.com, *-checkout-service, etc.).
      "https://*.paddle.com",
      // ProfitWell/Retain engagement telemetry (profitwell.js → public/api.profitwell.com).
      "https://*.profitwell.com",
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
      // Cal.com embed → its API/asset origins (booking scheduler embed).
      "https://app.cal.com",
      "https://cal.com",
      // Cloudflare Access fronts /admin. When the Access session lapses, Access
      // answers RSC fetches (/admin?_rsc=...) with a 302 to its login host
      // instead of serving the route. Without this, connect-src blocks that
      // cross-origin redirect and the soft navigation fails silently rather
      // than bouncing to the Access login. Mirror of the manifest-src entry.
      "https://makeitcompound.cloudflareaccess.com",
      // HubSpot chat — widget config/analytics beacons (api/track/forms
      // *.hubspot.com, *.hubapi.com) + the Conversations realtime channel
      // (usemessages.com, wss for live-chat delivery).
      "https://*.hubspot.com",
      "https://*.hubapi.com",
      "https://*.usemessages.com",
      "wss://*.usemessages.com",
      "https://*.hs-banner.com",
      "https://*.hscollectedforms.net",
      "https://*.hsforms.com",
    ],
    "frame-src": [
      "https://challenges.cloudflare.com",
      "https://cdn.plaid.com",
      "https://link.plaid.com",
      "https://hosted.plaid.com",
      "https://calendly.com",
      // Cal.com booking embed iframe (app.cal.com).
      "https://app.cal.com",
      // Paddle checkout overlay iframe (buy.paddle.com / sandbox-buy.paddle.com).
      "https://*.paddle.com",
      // HubSpot chat window renders inside an app*.hubspot.com iframe.
      "https://*.hubspot.com",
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
