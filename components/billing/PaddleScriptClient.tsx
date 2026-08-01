"use client";

import { useEffect } from "react";
import { initializePaddle } from "@paddle/paddle-js";

/**
 * Loads + initializes Paddle.js (the official `@paddle/paddle-js` package) with
 * our public client-side token, solely so Paddle Retain can operate.
 *
 * Paddle recommends initializing Paddle.js — beyond the pricing/checkout pages —
 * on BOTH:
 *   • public-facing marketing pages (the homepage) that Retain dunning emails
 *     can redirect a customer to, to confirm/complete a payment action, and
 *   • logged-in authenticated pages (the `/app` portal) so Retain can surface
 *     in-app payment-recovery / term-optimization notifications and its
 *     cancellation flows.
 *
 * Public marketing pages init with the standard config (no `pwCustomer`); a
 * live client token authenticates Billing AND Retain (no separate Retain
 * key/script). On AUTHENTICATED in-app pages, Paddle requires a `pwCustomer`
 * with the viewer's Paddle CUSTOMER id (`ctm_…`, NOT our user id) so Retain can
 * target in-app payment-recovery / term-optimization notifications and its
 * cancellation flows at the right customer — pass it via `pwCustomerId`. A user
 * who has never checked out has no customer id yet (still on the free trial);
 * we simply omit `pwCustomer` then, which Retain tolerates.
 *
 * Retain features only load on LIVE accounts; in sandbox the init is a harmless
 * no-op for Retain. This does NOT open a checkout — that's `app/checkout`.
 *
 * Best-effort and non-blocking: renders nothing, never throws into the page.
 *
 * This is the actual `@paddle/paddle-js` implementation. It's loaded lazily
 * via `next/dynamic` from the sibling PaddleScript.tsx wrapper (that's the
 * module every caller imports — never import this file directly) so the SDK
 * ships as its own chunk, fetched only when a page actually mounts
 * PaddleScript, instead of being statically bundled into every page that
 * does.
 */
export function PaddleScriptClient({
  token,
  environment,
  pwCustomerId,
}: {
  token: string;
  environment: "sandbox" | "production";
  /** Paddle customer id (`ctm_…`) for authenticated pages; omit on public pages. */
  pwCustomerId?: string | null;
}) {
  useEffect(() => {
    if (!token) return;
    const run = () => {
      // initializePaddle injects cdn.paddle.com/paddle/v2/paddle.js and sets the
      // environment for us — no manual Paddle.Environment.set needed. Safe to
      // call at any time relative to PaddleRetainScripts' literal tag: the SDK
      // checks the window global first, then finds an existing tag by
      // querySelector on the src URL — both paths are timing-agnostic.
      void initializePaddle({
        token,
        environment,
        // Only a real Paddle customer id is valid here — other ids/internal
        // identifiers don't work with Retain, so omit the key entirely otherwise.
        ...(pwCustomerId ? { pwCustomer: { id: pwCustomerId } } : {}),
      }).catch(() => {
        // Retain payment-recovery is non-critical — swallow init failures so a
        // Paddle/CDN hiccup never surfaces an error on a customer-facing page.
      });
    };
    // Init at idle rather than synchronously post-hydration — Retain is
    // deferrable chrome and this keeps its SDK work out of the INP-critical
    // window. The 2s timeout cap bounds how long the /app payment-recovery
    // (dunning) surface can lag on a busy main thread. requestIdleCallback is
    // missing on some WebKit versions, so the setTimeout fallback is required
    // (a bare call would throw synchronously and disable Retain there).
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(run, { timeout: 2000 });
      return () => cancelIdleCallback(id);
    }
    const t = setTimeout(run, 1);
    return () => clearTimeout(t);
  }, [token, environment, pwCustomerId]);

  return null;
}
