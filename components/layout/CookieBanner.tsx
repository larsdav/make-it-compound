"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";

const CONSENT_KEY = "mic-cookie-consent";

// Subscribe to localStorage's `storage` event so cross-tab consent changes
// propagate. The server snapshot is always "consented" so the banner does
// not render during SSR — that avoids the hydration mismatch we used to
// hit, and the client snapshot determines the real value after mount.
function subscribe(cb: () => void): () => void {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}
const getSnapshot       = () => localStorage.getItem(CONSENT_KEY) === "1";
const getServerSnapshot = () => true;

export default function CookieBanner() {
  const consented = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  function accept() {
    localStorage.setItem(CONSENT_KEY, "1");
    // Force the snapshot to refresh on this tab.
    window.dispatchEvent(new StorageEvent("storage", { key: CONSENT_KEY }));
  }

  if (consented) return null;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 p-4">
      <div className="max-w-4xl mx-auto bg-brand-green dark:bg-pine-deep text-white rounded-2xl shadow-xl px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <p className="text-sm leading-relaxed text-white/90">
          We use cookies to improve your experience and analyze site traffic.{" "}
          <Link
            href="/cookies"
            className="underline underline-offset-2 hover:text-brand-gold transition-colors"
          >
            Learn more
          </Link>
          .
        </p>
        <div className="flex items-center gap-3 shrink-0">
          <Link
            href="/cookies"
            className="text-sm font-semibold text-white/80 border border-white/40 px-4 py-2 rounded-xl hover:bg-white/10 transition-colors"
          >
            Manage Preferences
          </Link>
          <button
            onClick={accept}
            className="text-sm font-bold bg-brand-gold text-brand-black px-5 py-2 rounded-xl hover:bg-gold-light transition-colors"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
