"use client";

import { useEffect, useState } from "react";

/**
 * Renders a top-of-viewport banner while `navigator.onLine === false`.
 *
 * The browser fires `offline`/`online` events on the window — we read the
 * initial state from `navigator.onLine` so a tab that lost connection
 * before mount still shows the banner immediately. The component renders
 * nothing while online.
 */
export function OfflineBanner() {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    setIsOffline(typeof navigator !== "undefined" && !navigator.onLine);
    const goOffline = () => setIsOffline(true);
    const goOnline  = () => setIsOffline(false);
    window.addEventListener("offline", goOffline);
    window.addEventListener("online",  goOnline);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online",  goOnline);
    };
  }, []);

  if (!isOffline) return null;
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fixed top-0 inset-x-0 z-50 bg-amber-500 text-white text-center py-2 text-sm font-medium shadow"
    >
      You&rsquo;re offline. Some features may be unavailable until you reconnect.
    </div>
  );
}
