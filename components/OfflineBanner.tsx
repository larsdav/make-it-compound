"use client";

import { useSyncExternalStore } from "react";

/**
 * Renders a top-of-viewport banner while `navigator.onLine === false`.
 *
 * The browser fires `offline`/`online` events on the window — we read the
 * initial state from `navigator.onLine` so a tab that lost connection
 * before mount still shows the banner immediately. The component renders
 * nothing while online.
 */
function subscribe(cb: () => void): () => void {
  window.addEventListener("offline", cb);
  window.addEventListener("online",  cb);
  return () => {
    window.removeEventListener("offline", cb);
    window.removeEventListener("online",  cb);
  };
}
const getOnline       = () => navigator.onLine;
const getServerOnline = () => true; // SSR fallback — assume online so we render nothing on the server

export function OfflineBanner() {
  // useSyncExternalStore is the React-recommended way to subscribe to
  // browser globals without the setState-in-effect anti-pattern. The
  // server snapshot returns `true` (online) so SSR renders nothing —
  // the rare offline-on-first-paint case lights up post-hydration.
  const online = useSyncExternalStore(subscribe, getOnline, getServerOnline);
  if (online) return null;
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
