import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import Script from "next/script";
import { Toaster } from "sonner";
import { OfflineBanner } from "@/components/OfflineBanner";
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
    "Turning everyday dollars into lasting wealth. Financial coaching and free tools for middle-income families ready to take control of their money.",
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
    { media: "(prefers-color-scheme: light)", color: "#FAF8F4" },
    { media: "(prefers-color-scheme: dark)",  color: "#085041" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Read the per-request nonce set by middleware so Next.js propagates it to
  // all <script> tags it generates — enabling CSP without 'unsafe-inline'.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={`${inter.variable} h-full`} suppressHydrationWarning>
      <head>
        {/* These origins aren't used on every route — the dashboard hits none
            of them on first paint. Use dns-prefetch globally (cheap DNS warm,
            no wasted TLS) and let the specific routes that need a TLS handshake
            ready (Plaid Link on /app/accounts, Sanity images on /blog) add
            their own preconnect via next/head. */}
        <link rel="dns-prefetch" href="https://vhtgxnhchlbucrkonogx.supabase.co" />
        <link rel="dns-prefetch" href="https://cdn.plaid.com" />
        <link rel="dns-prefetch" href="https://js.stripe.com" />
        <link rel="dns-prefetch" href="https://cdn.sanity.io" />
        <link rel="dns-prefetch" href="https://production.plaid.com" />
        <link rel="dns-prefetch" href="https://api.stripe.com" />
        <link rel="dns-prefetch" href="https://gateway.ai.cloudflare.com" />

        {/* Pre-paint theme switch — runs before first paint to avoid a flash.
            Uses a plain <script> rather than next/script because:
              (a) it must run synchronously before the first paint, and
              (b) <Script strategy="beforeInteractive" nonce={...}> caused a
                  hydration mismatch — Next emits the nonce server-side but
                  the React tree didn't carry it, so React saw nonce="" on
                  hydration. Plain <script> in <head> is SSR-only and never
                  hydrates, eliminating the mismatch.
            The `nonce` prop is still required so our CSP (no 'unsafe-inline')
            allows the inline body. */}
        <script
          // suppressHydrationWarning lets React skip diffing nonce attributes
          // even in the (rare) case some browser extension touches the node.
          suppressHydrationWarning
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('mic-theme');var d=t||(window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');if(d==='dark')document.documentElement.classList.add('dark');}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col antialiased bg-brand-cream dark:bg-gray-950 text-brand-black dark:text-white">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-4 focus:py-2 focus:bg-brand-black focus:text-white focus:rounded-lg focus:shadow-lg"
        >
          Skip to main content
        </a>
        <OfflineBanner />
        {children}
        <Toaster richColors position="top-right" />
        {/* Cloudflare Web Analytics — privacy-friendly, no cookies */}
        {process.env.NEXT_PUBLIC_CF_ANALYTICS_TOKEN && (
          <Script
            defer
            src="https://static.cloudflare.com/beacon.js/v1/beam.js"
            data-cf-beacon={`{"token": "${process.env.NEXT_PUBLIC_CF_ANALYTICS_TOKEN}"}`}
            strategy="afterInteractive"
            nonce={nonce}
          />
        )}
        {/* Google Analytics 4 */}
        {process.env.NEXT_PUBLIC_GA_ID && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${process.env.NEXT_PUBLIC_GA_ID}`}
              strategy="afterInteractive"
              nonce={nonce}
            />
            <Script id="ga-init" strategy="afterInteractive" nonce={nonce}>
              {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${process.env.NEXT_PUBLIC_GA_ID}');`}
            </Script>
          </>
        )}
      </body>
    </html>
  );
}
