"use client";

/**
 * Registers /sw.js once on mount. Renders nothing. Mounted in the portal
 * layout so the service worker is available for Web Push (and the offline
 * navigation fallback) across every /app page.
 *
 * Registration is idempotent — the browser no-ops a repeat register for the
 * same script URL, so re-mounts (client navigations) don't churn.
 */

import { useEffect } from "react";

export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    // Defer until idle so registration never competes with first paint.
    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        /* SW registration failing is non-fatal — the app works without it. */
      });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }, []);

  return null;
}
