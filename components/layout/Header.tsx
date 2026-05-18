"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import Button from "@/components/ui/Button";
import { NAV_LINKS } from "@/lib/constants";

const BAR_KEY    = "mic-budget-kit-bar-dismissed";
// localStorage.setItem doesn't fire the native "storage" event in the same
// window — only in other tabs. We dispatch this custom event after a dismiss
// so useSyncExternalStore picks the change up immediately.
const BAR_EVENT  = "mic:bar-dismissed-change";

function subscribeBarDismissed(callback: () => void): () => void {
  window.addEventListener(BAR_EVENT,   callback);
  window.addEventListener("storage",   callback); // cross-tab sync
  return () => {
    window.removeEventListener(BAR_EVENT,   callback);
    window.removeEventListener("storage",   callback);
  };
}

function getBarDismissed(): boolean {
  return localStorage.getItem(BAR_KEY) === "1";
}

// During SSR we don't have localStorage. Reporting "dismissed" hides the bar
// in the initial HTML, which avoids the post-hydration flicker that we'd see
// if the SSR snapshot disagreed with the eventual client value.
function getServerBarDismissed(): boolean {
  return true;
}

export default function Header() {
  const [mobileOpen, setMobileOpen] = useState(false);
  // useSyncExternalStore is the React 19 way to bind component state to an
  // external store (here: localStorage). Replaces the previous
  // useEffect-that-setState pattern, which the new react-hooks lint rule
  // rejects for triggering cascading renders.
  const barDismissed = useSyncExternalStore(
    subscribeBarDismissed,
    getBarDismissed,
    getServerBarDismissed,
  );
  const pathname = usePathname();

  function dismissBar() {
    localStorage.setItem(BAR_KEY, "1");
    window.dispatchEvent(new Event(BAR_EVENT));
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
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
