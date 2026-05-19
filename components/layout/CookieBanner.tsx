"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

const CONSENT_KEY = "mic-cookie-consent";

export default function CookieBanner() {
  // Start hidden on both server + client to avoid hydration mismatch.
  // After mount, check localStorage and reveal if no consent yet.
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (localStorage.getItem(CONSENT_KEY) !== "1") setVisible(true);
  }, []);

  function accept() {
    localStorage.setItem(CONSENT_KEY, "1");
    setVisible(false);
  }

  if (!visible) return null;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 p-4">
      <div className="max-w-4xl mx-auto bg-brand-green text-white rounded-2xl shadow-xl px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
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
            className="text-sm font-bold bg-brand-gold text-brand-black px-5 py-2 rounded-xl hover:bg-amber-400 transition-colors"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
