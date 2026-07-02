import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import Script from "next/script";
import { Toaster } from "sonner";
import { OfflineBanner } from "@/components/OfflineBanner";
import { WebVitals } from "@/components/WebVitals";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "Make It Compound | Personal Finance Coaching for Families",
    template: "%s | Make It Compound",
  },
  description:
    "Every dollar, building on the last. Financial coaching and free tools for middle-income families ready to take control of their money.",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Make It Compound" },
  manifest: "/manifest.json",
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"
  ),
  openGraph: {
    type: "website",
    siteName: "Make It Compound",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Make It Compound — Turning everyday dollars into lasting wealth",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    site: "@makeitcompound",
    creator: "@makeitcompound",
  },
};

/**
 * Mobile viewport + theme colour. Lives in its own export per Next 13+:
 *   • viewport: prevents iOS Safari from rendering at 980 px and zooming out.
 *   • themeColor: tints the mobile address bar + PWA splash background.
 *   • viewportFit: "cover" enables `env(safe-area-inset-*)` on notched devices
 *     so we can extend backgrounds to the screen edge without clipping content.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FBFAF4" },
    { media: "(prefers-color-scheme: dark)",  color: "#0E1512" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Read the theme cookie value stamped onto the request by middleware as
  // x-mic-theme. Using this to set the `dark` class on <html> server-side
  // eliminates the flash that the old pre-paint inline script prevented, and
  // removes the last inline script so the nonce-based CSP can be dropped in
  // favour of SRI + strict-dynamic, which in turn unblocks PPR.
  // Falls back to no class (light) when the header is absent (unauthenticated
  // marketing pages, first visit before the cookie exists).
  // headers() is a dynamic API that throws during build-time static generation
  // (DYNAMIC_SERVER_USAGE). We catch that here so statically pre-rendered pages
  // (e.g. blog posts via generateStaticParams + revalidate) can build without
  // error. At actual request time headers() succeeds as normal, giving portal
  // pages their dark-mode class and CSP nonce. Marketing pages (blog, etc.) are
  // light-only and have no per-request CSP, so defaulting to "" is correct.
  let h: Awaited<ReturnType<typeof headers>> | null = null;
  try { h = await headers(); } catch { h = null; }

  const themeCookie = h?.get("x-mic-theme") ?? null;
  // Dark mode is a portal-only feature: only /app, /admin, and /coach mount the
  // ThemeProvider + theme toggle. The mic-theme cookie is path=/ so it rides
  // along to the marketing (`(main)`) and auth (`(auth)`) pages too, but those
  // are styled light-first with no way to toggle back — so we scope the `dark`
  // class to the portal paths via the middleware-stamped x-pathname header.
  const pathname = h?.get("x-pathname") ?? "";
  const isPortalPath =
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/coach" ||
    pathname.startsWith("/coach/");
  // "system" means "let the OS decide" — we can't know the OS preference
  // server-side, so we omit the class and let ThemeProvider resolve it
  // client-side on mount. The OS-default case is light, so omitting `dark`
  // is the correct server-side default.
  const darkClass = isPortalPath && themeCookie === "dark" ? "dark" : "";

  // Per-request CSP nonce — middleware forwards the full CSP (with
  // `'nonce-<nonce>'` in script-src) on the request header (middleware.ts).
  // We pull it back out so the literal Paddle.js <script> below carries the
  // matching nonce and `strict-dynamic` allows it. Absent on any path the
  // middleware doesn't CSP (then the tag is simply omitted — Paddle.js still
  // loads via PaddleScript's client-side initializePaddle).
  const cspNonce =
    h?.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1] ?? "";

  // ProfitWell/Retain engagement-snippet "pw-auth" token. Paddle derives it from
  // the Paddle.js client token by prefixing `paddletoken_` — verified against
  // the live profitwell.js request (PADDLE_CLIENT_TOKEN
  // `live_355…` → `?auth=paddletoken_live_355…`). So we reuse the already-
  // configured PADDLE_CLIENT_TOKEN (set per-env in wrangler.jsonc) rather than a
  // separate secret. Paddle's Retain engagement-snippet checker greps the RAW
  // HTML for the legacy ProfitWell snippet (`id="profitwell-js"` +
  // public.profitwell.com/js/profitwell.js) and reports "snippet not found"
  // otherwise, because paddle.js loads profitwell.js only at runtime — invisible
  // to a raw-HTML grep. Empty token (unset) → snippet not rendered.
  const paddleClientToken = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const profitwellToken = paddleClientToken ? `paddletoken_${paddleClientToken}` : "";

  return (
    <html lang="en" className={`${inter.variable} h-full ${darkClass}`.trim()} suppressHydrationWarning>
      <head>
        {/* These origins aren't used on every route — the dashboard hits none
            of them on first paint. Use dns-prefetch globally (cheap DNS warm,
            no wasted TLS) and let the specific routes that need a TLS handshake
            ready (Plaid Link on /app/accounts, Sanity images on /blog) add
            their own preconnect via next/head. */}
        <link rel="dns-prefetch" href="https://vhtgxnhchlbucrkonogx.supabase.co" />
        <link rel="dns-prefetch" href="https://cdn.plaid.com" />
        <link rel="dns-prefetch" href="https://cdn.paddle.com" />
        <link rel="dns-prefetch" href="https://cdn.sanity.io" />
        <link rel="dns-prefetch" href="https://production.plaid.com" />
        <link rel="dns-prefetch" href="https://gateway.ai.cloudflare.com" />
      </head>
      <body className="min-h-full flex flex-col antialiased bg-brand-cream dark:bg-ink-900 text-brand-black dark:text-ink-50">
        {/* Paddle.js (Paddle Retain) — emitted as a LITERAL <script src> tag in
            the server-rendered HTML so Paddle's installation/snippet checker
            (which fetches the page and greps the HTML for the paddle.js tag)
            can detect it. NOTE: next/script `strategy="beforeInteractive"` does
            NOT do this — Next renders it as a <link rel=preload> + a __next_s
            bootstrap entry, with no literal <script src> tag, so the checker
            found nothing (the cause of the "snippet checker is being blocked,
            validate manually" report). A raw <script> renders verbatim in SSR
            HTML. It carries the per-request CSP nonce so `strict-dynamic`
            allows it (cdn.paddle.com is also in the script-src fallback for
            older browsers). NO Subresource Integrity hash here — Paddle
            mandates loading paddle.js directly from cdn.paddle.com and rolls
            the file forward for security/feature updates, so a pinned
            integrity= would break it on their next push; the nonce +
            strict-dynamic CSP is the sanctioned protection. This sets
            window.Paddle + window.PaddleBillingV1;
            PaddleScript's client-side initializePaddle then reuses that global
            (no double load) to Initialize with our token on the homepage + the
            /app portal. `async` keeps it off the critical render path. */}
        <script
          src="https://cdn.paddle.com/paddle/v2/paddle.js"
          nonce={cspNonce || undefined}
          async
        />
        {/* ProfitWell / Paddle Retain engagement snippet — the LITERAL legacy
            snippet Paddle's Retain engagement-snippet checker greps the raw HTML
            for (`id="profitwell-js"` + data-pw-auth + the IIFE that loads
            public.profitwell.com/js/profitwell.js). Per Paddle's SPA install
            guide this loader goes ONCE on the root document with NO
            `profitwell('start'…)` call — user identity is attached separately
            after login (paddle.js's initializePaddle + pwCustomer already does
            that on /app). Matches the documented snippet verbatim minus the
            start call. Nonce-stamped so strict-dynamic permits the inline IIFE;
            it then injects profitwell.js (allowed via strict-dynamic, with
            public.profitwell.com in the script-src fallback). Rendered whenever
            PADDLE_CLIENT_TOKEN is set (both envs). */}
        {profitwellToken && (
          <script
            id="profitwell-js"
            data-pw-auth={profitwellToken}
            nonce={cspNonce || undefined}
            dangerouslySetInnerHTML={{
              __html:
                "(function(i,s,o,g,r,a,m){i[o]=i[o]||function(){(i[o].q=i[o].q||[]).push(arguments)};" +
                "a=s.createElement(g);m=s.getElementsByTagName(g)[0];a.async=1;a.src=r+'?auth='+" +
                "s.getElementById(o+'-js').getAttribute('data-pw-auth');m.parentNode.insertBefore(a,m);" +
                "})(window,document,'profitwell','script','https://public.profitwell.com/js/profitwell.js');",
            }}
          />
        )}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-4 focus:py-2 focus:bg-brand-black focus:text-white focus:rounded-lg focus:shadow-lg"
        >
          Skip to main content
        </a>
        <OfflineBanner />
        <WebVitals />
        {children}
        <Toaster richColors position="top-right" />
        {/* Cloudflare Web Analytics — privacy-friendly, no cookies */}
        {process.env.NEXT_PUBLIC_CF_ANALYTICS_TOKEN && (
          <Script
            defer
            src="https://static.cloudflare.com/beacon.js/v1/beam.js"
            data-cf-beacon={`{"token": "${process.env.NEXT_PUBLIC_CF_ANALYTICS_TOKEN}"}`}
            strategy="afterInteractive"
          />
        )}
      </body>
    </html>
  );
}
