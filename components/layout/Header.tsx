"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import Button from "@/components/ui/Button";
import { NAV_LINKS } from "@/lib/constants";

const BAR_KEY = "mic-budget-kit-bar-dismissed";

export default function Header() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [barDismissed, setBarDismissed] = useState(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem(BAR_KEY) === "1";
  });
  const pathname = usePathname();

  function dismissBar() {
    setBarDismissed(true);
    localStorage.setItem(BAR_KEY, "1");
  }

  return (
    <header className="sticky top-0 z-50 shadow-sm">
      {/* Skip-to-content link for keyboard users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[60] focus:bg-brand-green focus:text-white focus:px-4 focus:py-2 focus:rounded-xl focus:shadow-lg focus:font-semibold focus:text-sm"
      >
        Skip to content
      </a>
      {/* Announcement bar */}
      {!barDismissed && (
        <div className="bg-brand-green relative flex items-center justify-center px-4 py-2.5">
          <Link
            href="/free-budget-kit"
            className="text-brand-gold font-semibold text-sm hover:text-amber-300 transition-colors"
          >
            Free Download: The Family Budget Starter Kit →
          </Link>
          <button
            onClick={dismissBar}
            aria-label="Dismiss announcement"
            className="absolute right-2 p-2 text-white/80 hover:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Main nav */}
      <div className="bg-white/95 backdrop-blur border-b border-stone-100">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-20">
            {/* Logo + tagline */}
            <Link
              href="/"
              className="flex flex-col leading-none shrink-0 group"
            >
              <span className="text-xl font-bold text-brand-black tracking-tight">
                Make It <span className="text-brand-green">Compound</span>
              </span>
              <span className="hidden sm:block text-[10px] font-semibold text-slate-500 uppercase tracking-[0.18em] mt-1 group-hover:text-brand-green transition-colors">
                Financial Coaching &amp; Budget App
              </span>
            </Link>

            {/* Desktop nav */}
            <nav className="hidden lg:flex items-center gap-7">
              {NAV_LINKS.map(({ label, href }) => (
                <Link
                  key={href}
                  href={href}
                  className={`text-sm font-medium transition-colors hover:text-brand-green ${
                    pathname === href ? "text-brand-green" : "text-slate-700"
                  }`}
                >
                  {label}
                </Link>
              ))}
            </nav>

            {/* CTA + hamburger */}
            <div className="flex items-center gap-3">
              {/* "Compound" sign-in button — branded but lightweight. A small
                  pill, single line, semibold (not bold). The gold dot anchors
                  it as the app entry; the muted "budget app" suffix calls
                  out what Compound is without dominating the header. */}
              <Link
                href="/login"
                aria-label="Sign in to Compound — the budget app"
                className="hidden lg:inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-brand-black/95 hover:bg-brand-green text-white text-sm transition-colors"
              >
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-brand-gold" />
                <span className="font-semibold tracking-tight">Compound</span>
                <span className="text-white/60 text-xs">· budget app</span>
              </Link>
              <div className="hidden lg:block">
                <Button href="/signup" variant="primary" size="sm">
                  Try Compound Free
                </Button>
              </div>
              <div className="hidden lg:block">
                <Button href="/book" variant="secondary" size="sm">
                  Book a Call
                </Button>
              </div>
              <button
                onClick={() => setMobileOpen(!mobileOpen)}
                className="lg:hidden p-2.5 rounded-md text-slate-500 hover:text-brand-black"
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
                    : "text-slate-700"
                }`}
              >
                {label}
              </Link>
            ))}
            <div className="pt-3 space-y-2">
              <Button
                href="/signup"
                variant="primary"
                size="md"
                className="w-full"
                onClick={() => setMobileOpen(false)}
              >
                Try Compound Free
              </Button>
              <Button
                href="/book"
                variant="secondary"
                size="md"
                className="w-full"
                onClick={() => setMobileOpen(false)}
              >
                Book a Call
              </Button>
              <Link
                href="/login"
                onClick={() => setMobileOpen(false)}
                className="flex items-center justify-center gap-2.5 w-full px-4 py-2.5 rounded-xl bg-brand-black text-white hover:bg-brand-green transition-colors"
                aria-label="Sign in to Compound — the budget app"
              >
                <span aria-hidden="true" className="w-7 h-7 rounded-lg bg-brand-gold text-brand-black flex items-center justify-center font-bold text-sm">
                  C
                </span>
                <span className="flex flex-col leading-tight items-start">
                  <span className="text-[9px] font-bold text-brand-gold uppercase tracking-[0.15em]">
                    Budget App
                  </span>
                  <span className="text-sm font-bold tracking-tight">
                    Open Compound
                  </span>
                </span>
              </Link>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
