import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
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
  alternates: {
    types: { "application/rss+xml": [{ url: "/feed.xml", title: "Make It Compound Blog" }] },
  },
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
  // DO NOT call headers()/cookies() here. Any dynamic-API call in the ROOT
  // layout marks EVERY route in the app dynamic — catching the build-time
  // DYNAMIC_SERVER_USAGE throw does not undo the classification — which is
  // exactly how the entire marketing site ended up per-request SSR with zero
  // static pages until the 2026-07-08 SEO audit. The `dark` class that used to
  // be read from the x-mic-theme header here is now stamped pre-paint by
  // components/portal/PortalThemeScript, mounted only in the three portal
  // layouts (which are per-request dynamic anyway). Marketing + auth zones are
  // light-only by design and never needed it.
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
        <link rel="dns-prefetch" href="https://cdn.paddle.com" />
        <link rel="dns-prefetch" href="https://cdn.sanity.io" />
        <link rel="dns-prefetch" href="https://production.plaid.com" />
        <link rel="dns-prefetch" href="https://gateway.ai.cloudflare.com" />
      </head>
      <body className="min-h-full flex flex-col antialiased bg-brand-cream dark:bg-ink-900 text-brand-black dark:text-ink-50">
        {/* Paddle.js + ProfitWell/Retain snippet moved to
            components/billing/PaddleRetainScripts (2026-07-07) — mounted only
            on the marketing homepage (snippet checker + public-site Retain)
            and the /app portal layout (Retain interventions). Rendering them
            here shipped both third-party scripts on every route, including
            legal pages, blog posts, and help articles that never use them. */}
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
