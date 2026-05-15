import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Page Not Found | Make It Compound",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <div className="min-h-screen flex flex-col bg-brand-cream">
      {/* Logo bar */}
      <div className="bg-brand-green py-4 px-4 text-center">
        <Link
          href="/"
          className="text-lg font-bold text-white tracking-tight hover:text-brand-gold transition-colors"
        >
          Make It <span className="text-brand-gold">Compound</span>
        </Link>
      </div>

      {/* Content */}
      <div className="flex-1 flex items-center justify-center px-4 py-24">
        <div className="text-center max-w-lg">
          <p className="text-8xl lg:text-9xl font-bold text-brand-green leading-none mb-6 select-none">
            404
          </p>
          <h1 className="text-2xl lg:text-3xl font-bold text-brand-black leading-snug mb-4">
            Looks like this page hasn&apos;t compounded yet.
          </h1>
          <p className="text-slate-600 leading-relaxed mb-10">
            The page you&apos;re looking for doesn&apos;t exist or may have moved. But
            don&apos;t let that slow your financial journey — there&apos;s plenty to explore.
          </p>

          {/* Helpful links */}
          <div className="flex flex-wrap justify-center gap-3 mb-10">
            {[
              { label: "Home", href: "/" },
              { label: "Blog", href: "/blog" },
              { label: "Book a Call", href: "/book" },
            ].map(({ label, href }) => (
              <Link
                key={href}
                href={href}
                className="border-2 border-stone-200 text-slate-600 font-medium text-sm px-4 py-2 rounded-xl hover:border-brand-green hover:text-brand-green transition-colors"
              >
                {label}
              </Link>
            ))}
          </div>

          {/* Primary CTA */}
          <Link
            href="/"
            className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-amber-400 transition-colors text-sm"
          >
            Back to Home
          </Link>

          {/* Secondary link */}
          <p className="mt-6">
            <Link
              href="/free-budget-kit"
              className="text-brand-green text-sm hover:text-brand-gold transition-colors"
            >
              Or grab the free Family Budget Starter Kit while you&apos;re here →
            </Link>
          </p>
        </div>
      </div>

      {/* Footer */}
      <footer className="bg-white border-t border-stone-100 py-6 px-4 text-center">
        <p className="text-xs text-slate-400">
          © {new Date().getFullYear()} Make It Compound. All rights reserved.
        </p>
      </footer>
    </div>
  );
}
