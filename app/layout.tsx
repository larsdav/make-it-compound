import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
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
  manifest: "/manifest.json",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Make It Compound" },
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

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} h-full`} suppressHydrationWarning>
      <head>
        {/*
         * Preconnect hints for the third parties we load dynamically.
         * Each saves a TLS handshake (~100-300 ms) the first time the user
         * touches a Plaid Link iframe, Stripe Checkout, or the AI Gateway.
         * `crossOrigin="anonymous"` matches the credentialed mode used by
         * fetch + iframe; without it Chrome treats them as a separate
         * connection and re-handshakes.
         */}
        <link rel="preconnect" href="https://vhtgxnhchlbucrkonogx.supabase.co" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://cdn.plaid.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://production.plaid.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://js.stripe.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://gateway.ai.cloudflare.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://api.stripe.com" />
        <link rel="dns-prefetch" href="https://cdn.sanity.io" />

        {/*
         * Pre-paint theme switch — set the html.dark class before first paint
         * to avoid a light→dark flash. In Next 16 the React reconciler warns
         * if you render a raw <script> tag inside a component, because it
         * never executes the inner code on client re-render. next/script with
         * strategy="beforeInteractive" produces the same pre-hydration effect
         * without the warning: Next inlines this into the HTML at SSR time.
         */}
        <Script id="mic-theme-bootstrap" strategy="beforeInteractive">
          {`(function(){try{var t=localStorage.getItem('mic-theme');var d=t||(window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');if(d==='dark')document.documentElement.classList.add('dark');}catch(e){}})();`}
        </Script>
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
          />
        )}
        {/* Google Analytics 4 */}
        {process.env.NEXT_PUBLIC_GA_ID && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${process.env.NEXT_PUBLIC_GA_ID}`}
              strategy="afterInteractive"
            />
            <Script id="ga-init" strategy="afterInteractive">
              {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${process.env.NEXT_PUBLIC_GA_ID}');`}
            </Script>
          </>
        )}
      </body>
    </html>
  );
}
