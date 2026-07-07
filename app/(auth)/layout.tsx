import Link from "next/link";
import Image from "next/image";
import ForceLightTheme from "@/components/layout/ForceLightTheme";
import AttributionCapture from "@/components/marketing/AttributionCapture";
import CookieBanner from "@/components/layout/CookieBanner";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-brand-cream">
      <ForceLightTheme />
      {/* Ads/referrals often land directly on /signup or /login — capture the
          first touch here too, not just on the marketing layout. */}
      <AttributionCapture />
      <div className="bg-brand-green py-4 px-4 text-center">
        <Link href="/" className="inline-block">
          <Image
            src="/logo-horizontal-reversed.svg"
            alt="Make It Compound"
            width={636}
            height={162}
            unoptimized
            priority
            className="mx-auto h-7 w-auto"
          />
        </Link>
      </div>
      <main id="main-content" className="flex-1 flex items-center justify-center px-4 py-12">
        {children}
      </main>
      <footer className="bg-white border-t border-stone-100 py-6 px-4 text-center text-xs text-gray-500" suppressHydrationWarning>
        © {new Date().getFullYear()} Make It Compound
      </footer>
      {/* Consent path for ad landings that skip the marketing site entirely —
          AttributionCapture's cookie write is gated on this banner's Accept. */}
      <CookieBanner />
    </div>
  );
}
