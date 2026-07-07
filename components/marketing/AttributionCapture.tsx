"use client";

import { useEffect } from "react";
import {
  ATTRIBUTION_COOKIE,
  ATTRIBUTION_COOKIE_MAX_AGE_S,
  buildFirstTouch,
  serializeAttribution,
} from "@/lib/attribution";
import { hasCookieConsent } from "@/lib/cookie-consent";

/** sessionStorage key parking a first touch captured BEFORE consent. */
const PENDING_KEY = "mic_attrib_pending";

/**
 * First-touch attribution capture (growth plan WS-1). Mounted in the
 * marketing + auth layouts; renders nothing.
 *
 * Runs CLIENT-side by design: marketing HTML is served from the Cloudflare
 * edge cache (docs/marketing-edge-cache.md), so middleware can't set
 * per-visitor cookies on those routes. First-touch wins: an existing cookie
 * or stash is never overwritten. Consumed + cleared by completePostAuth at
 * first profile creation (lib/auth/post-login.ts).
 *
 * CONSENT-GATED (2026-07-07): the cookie is written only after the visitor
 * accepts the cookie banner. Because acceptance usually happens AFTER landing
 * (when the utm params are gone from the URL), the first touch is computed
 * immediately and parked in sessionStorage until consent arrives — the
 * banner's Accept dispatches a StorageEvent (see CookieBanner), which flushes
 * the parked value into the real cookie. No accept → the stash dies with the
 * tab and no cookie is ever set.
 */
export default function AttributionCapture() {
  useEffect(() => {
    try {
      const cookieAlreadySet = document.cookie
        .split("; ")
        .some((c) => c.startsWith(`${ATTRIBUTION_COOKIE}=`));
      if (cookieAlreadySet) return;

      // Capture NOW — first-touch wins, never overwrite an earlier stash.
      if (!sessionStorage.getItem(PENDING_KEY)) {
        const firstTouch = buildFirstTouch({
          search: window.location.search,
          referrer: document.referrer,
          path: window.location.pathname,
          ownHost: window.location.host,
          now: new Date(),
        });
        if (firstTouch) {
          sessionStorage.setItem(PENDING_KEY, serializeAttribution(firstTouch));
        }
      }

      /** Returns true when finished (consented — flushed, or nothing to flush). */
      const flushIfConsented = (): boolean => {
        if (!hasCookieConsent()) return false;
        const pending = sessionStorage.getItem(PENDING_KEY);
        if (pending) {
          const exists = document.cookie
            .split("; ")
            .some((c) => c.startsWith(`${ATTRIBUTION_COOKIE}=`));
          if (!exists) {
            // No Secure on plain-http local dev — the browser drops the write.
            const secure = window.location.protocol === "https:" ? "; Secure" : "";
            document.cookie =
              `${ATTRIBUTION_COOKIE}=${encodeURIComponent(pending)}` +
              `; Max-Age=${ATTRIBUTION_COOKIE_MAX_AGE_S}; Path=/; SameSite=Lax${secure}`;
          }
          sessionStorage.removeItem(PENDING_KEY);
        }
        return true;
      };

      if (flushIfConsented()) return;

      // Not consented yet — wait for the banner's Accept. CookieBanner
      // dispatches a synthetic StorageEvent on accept (same tab); the native
      // event covers an accept in another tab.
      const onStorage = () => {
        if (flushIfConsented()) window.removeEventListener("storage", onStorage);
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    } catch {
      // Attribution is best-effort — never let it break a page.
    }
  }, []);

  return null;
}
