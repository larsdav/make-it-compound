import type { Metadata } from "next";
import { Inter } from "next/font/google";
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
    "Turning everyday dollars into lasting wealth. Financial coaching, courses, and free tools for middle-income families ready to take control of their money.",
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

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} h-full`}>
      <body className="min-h-full flex flex-col antialiased bg-brand-cream text-brand-black">
        {children}
      </body>
    </html>
  );
}
