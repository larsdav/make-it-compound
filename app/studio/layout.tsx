import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";

// SECURITY: /studio is blocked in production by middleware.ts and this
// layout. Do not remove either guard.

export const metadata: Metadata = {
  title: "Sanity Studio — Make It Compound",
  robots: "noindex, nofollow",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function StudioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  return <>{children}</>;
}
