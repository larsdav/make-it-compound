"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import Button from "@/components/ui/Button";
import { NAV_LINKS } from "@/lib/constants";

export default function Header() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-50 shadow-sm">
      {/* Skip-to-content link for keyboard users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[60] focus:bg-brand-green focus:text-white focus:px-4 focus:py-2 focus:rounded-xl focus:shadow-lg focus:font-semibold focus:text-sm"
      >
        Skip to content
      </a>

      {/* Main nav */}
      <div className="bg-white/95 backdrop-blur border-b border-stone-100">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-20">
            {/* Logo + tagline */}
            <Link
              href="/"
              className="flex flex-col leading-none shrink-0 group"
            >
              <Image
                src="/logo-horizontal.svg"
                alt="Make It Compound"
                width={636}
                height={162}
                unoptimized
                priority
                className="h-9 w-auto"
              />
              <span className="hidden sm:block text-[10px] font-semibold text-gray-600 uppercase tracking-[0.18em] mt-1 group-hover:text-brand-green transition-colors">
                Budgeting App
              </span>
            </Link>

            {/* Desktop nav */}
            <nav className="hidden lg:flex items-center gap-7">
              {NAV_LINKS.map(({ label, href }) => (
                <Link
                  key={href}
                  href={href}
                  className={`text-sm font-medium transition-colors hover:text-brand-green ${
                    pathname === href ? "text-brand-green" : "text-gray-700"
                  }`}
                >
                  {label}
                </Link>
              ))}
            </nav>

            {/* CTA + hamburger */}
            <div className="flex items-center gap-3">
              {/* Single primary CTA — "Try It Free" is demoted to a ghost
                  text link (2026-07-10 UI audit) so the two CTAs aren't the
                  same visual weight. */}
              <div className="hidden lg:block">
                <Button href="/signup" variant="ghost" size="sm">
                  Try It Free
                </Button>
              </div>
              <div className="hidden lg:block">
                <Button href="/coaches/apply" variant="accent" size="sm">
                  Apply as a Coach
                </Button>
              </div>
              <button
                onClick={() => setMobileOpen(!mobileOpen)}
                className="lg:hidden p-2.5 rounded-md text-gray-500 hover:text-brand-black"
                aria-label="Toggle navigation"
                aria-expanded={mobileOpen}
                aria-controls="mobile-menu"
              >
                {mobileOpen ? (
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                ) : (
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Mobile menu */}
        {mobileOpen && (
          <div id="mobile-menu" className="lg:hidden border-t border-stone-100 bg-white px-4 pb-5 pt-3 space-y-1">
            {NAV_LINKS.map(({ label, href }) => (
              <Link
                key={href}
                href={href}
                onClick={() => setMobileOpen(false)}
                className={`block px-3 py-3 rounded-xl text-sm font-medium transition-colors hover:bg-brand-green-light hover:text-brand-green ${
                  pathname === href
                    ? "bg-brand-green-light text-brand-green"
                    : "text-gray-700"
                }`}
              >
                {label}
              </Link>
            ))}
            <div className="pt-3 space-y-2">
              <Button
                href="/coaches/apply"
                variant="accent"
                size="md"
                className="w-full"
                onClick={() => setMobileOpen(false)}
              >
                Apply as a Coach
              </Button>
              {/* Demoted to a ghost text link — see desktop nav comment above. */}
              <Button
                href="/signup"
                variant="ghost"
                size="md"
                className="w-full"
                onClick={() => setMobileOpen(false)}
              >
                Try It Free
              </Button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
