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
  // Read the theme cookie value stamped onto the request by middleware as
  // x-mic-theme. Using this to set the `dark` class on <html> server-side
  // eliminates the flash that the old pre-paint inline script prevented, and
  // removes the last inline script so the nonce-based CSP can be dropped in
  // favour of SRI + strict-dynamic, which in turn unblocks PPR.
  // Falls back to no class (light) when the header is absent (unauthenticated
  // marketing pages, first visit before the cookie exists).
  const h = await headers();
  const themeCookie = h.get("x-mic-theme");
  // Dark mode is a portal-only feature: only /app, /admin, and /coach mount the
  // ThemeProvider + theme toggle. The mic-theme cookie is path=/ so it rides
  // along to the marketing (`(main)`) and auth (`(auth)`) pages too, but those
  // are styled light-first with no way to toggle back — so we scope the `dark`
  // class to the portal paths via the middleware-stamped x-pathname header.
  const pathname = h.get("x-pathname") ?? "";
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
        <link rel="dns-prefetch" href="https://js.stripe.com" />
        <link rel="dns-prefetch" href="https://cdn.sanity.io" />
        <link rel="dns-prefetch" href="https://production.plaid.com" />
        <link rel="dns-prefetch" href="https://api.stripe.com" />
        <link rel="dns-prefetch" href="https://gateway.ai.cloudflare.com" />
      </head>
      <body className="min-h-full flex flex-col antialiased bg-brand-cream dark:bg-gray-950 text-brand-black dark:text-white">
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
