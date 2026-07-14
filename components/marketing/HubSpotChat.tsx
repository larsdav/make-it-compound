"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * HubSpot Conversations chat — click-to-load FACADE for portal
 * NEXT_PUBLIC_HUBSPOT_PORTAL_ID on the na2 hublet.
 *
 * Mounted ONLY on the high-intent marketing pages (homepage, /pricing,
 * /contact, /for-coaches) — NOT the (main) layout or root layout. Blog/help/
 * legal pages stay script-free for CWV + crawler TTFB (the same lesson as
 * PaddleRetainScripts' 2026-07-07 move out of the root layout), and the
 * authenticated portal is deliberately excluded: putting chat inside /app
 * would link app users to HubSpot contacts (privacy review) and trigger the
 * web↔mobile parity rule.
 *
 * FACADE (2026-07-14, replaced the lazyOnload loader): the page renders a
 * static launcher button only; the hs-scripts loader (and the ~8 secondary
 * scripts it chains — analytics, banner, collected forms, ads pixel,
 * conversations-embed) is injected on FIRST CLICK, then the real widget opens
 * (`widget.load({ widgetOpen: true })`) and the facade unmounts. Nothing
 * loads for visitors who never click — including HubSpot page-view tracking,
 * a deliberate tradeoff (chat is the only thing these pages use HubSpot for).
 * `hsConversationsSettings.loadImmediately = false` stops the loader from
 * racing its own launcher against ours. On SPA navigation to another chat
 * page after a load, the mount effect detects the already-injected loader and
 * renders nothing (HubSpot's own launcher persists across client navigations).
 *
 * The script src is host-allowlisted in lib/csp.ts (marketing CSP has no
 * strict-dynamic; the HubSpot host families are listed there — extend that
 * list, not this file, if HubSpot adds a blocked host).
 *
 * NEXT_PUBLIC_HUBSPOT_PORTAL_ID inlines at BUILD time, so it lives in the
 * committed .env.build.{prod,dev} files as well as wrangler.jsonc (same rule
 * as the Sanity ids / PADDLE_CLIENT_TOKEN). Unset = renders nothing — the
 * per-env off switch.
 */
const HUBSPOT_HUBLET = "na2";

// Cache-buster on the loader URL. HubSpot's CDN cached the PRE-publish
// loader (no conversations-embed → no chat bubble) with a multi-hour edge
// TTL on the canonical URL; an unseen query string misses that cache and
// pulls the current manifest from origin. Bump the value if a future
// HubSpot-side change (new chatflow/module) needs to propagate faster than
// their cache expires.
const LOADER_VERSION = "20260713";

const LOADER_ID = "hs-script-loader";

declare global {
  interface Window {
    hsConversationsSettings?: { loadImmediately?: boolean };
    hsConversationsOnReady?: Array<() => void>;
    HubSpotConversations?: {
      widget: {
        load: (opts?: { widgetOpen?: boolean }) => void;
        open: () => void;
      };
    };
  }
}

type LoadState = "idle" | "loading" | "loaded" | "error";

export default function HubSpotChat() {
  const portalId = process.env.NEXT_PUBLIC_HUBSPOT_PORTAL_ID;
  const [state, setState] = useState<LoadState>("idle");

  // SPA navigation between chat pages after a load: the loader script (and
  // HubSpot's own launcher) persist, so the fresh facade must stand down.
  // Runs in an effect (not lazy useState) to avoid a hydration mismatch.
  useEffect(() => {
    if (window.HubSpotConversations || document.getElementById(LOADER_ID)) {
      setState("loaded");
    }
  }, []);

  const openChat = useCallback(() => {
    if (!portalId || state === "loading" || state === "loaded") return;
    setState("loading");

    const onReady = () => {
      window.HubSpotConversations?.widget.load({ widgetOpen: true });
      setState("loaded");
    };
    if (window.HubSpotConversations) {
      onReady();
      return;
    }
    window.hsConversationsSettings = { loadImmediately: false };
    window.hsConversationsOnReady = [
      ...(window.hsConversationsOnReady ?? []),
      onReady,
    ];

    // Retry after a failed load: drop the dead tag so a fresh one refetches.
    document.getElementById(LOADER_ID)?.remove();
    const script = document.createElement("script");
    script.id = LOADER_ID;
    script.src = `https://js-${HUBSPOT_HUBLET}.hs-scripts.com/${portalId}.js?v=${LOADER_VERSION}`;
    script.async = true;
    script.onerror = () => setState("error");
    document.body.appendChild(script);
  }, [portalId, state]);

  if (!portalId || state === "loaded") return null;

  return (
    <button
      type="button"
      onClick={openChat}
      aria-label={state === "error" ? "Chat failed to load — try again" : "Chat with us"}
      title={state === "error" ? "Chat couldn't load. Click to try again." : "Chat with us"}
      className="fixed bottom-4 right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-brand-green text-white shadow-lg hover:bg-emerald-800 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-green"
    >
      {state === "loading" ? (
        <svg
          className="h-6 w-6 animate-spin"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
          />
        </svg>
      ) : (
        <svg
          className="h-6 w-6"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z" />
        </svg>
      )}
    </button>
  );
}
