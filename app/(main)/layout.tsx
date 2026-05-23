import type { Metadata } from "next";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import CookieBanner from "@/components/layout/CookieBanner";

export const metadata: Metadata = {
  manifest: "/manifest.json",
};

export default function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <Header />
      {/* tabIndex=-1 makes <main> programmatically focusable so the
          skip-link in <Header> actually moves keyboard focus here. Without
          it, browsers anchor-scroll but leave focus on the link. */}
      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">{children}</main>
      <Footer />
      <CookieBanner />
    </>
  );
}
