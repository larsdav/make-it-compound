"use client";

import Script from "next/script";

/**
 * HubSpot Conversations chat widget — the tracking-code loader for portal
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
 * strategy="lazyOnload" defers the loader (and the chain of secondary
 * scripts it pulls) until browser idle after load — unlike Paddle there is
 * no snippet checker grepping the raw HTML, so nothing needs to be a literal
 * server-rendered tag. The script src is host-allowlisted in lib/csp.ts
 * (marketing CSP has no strict-dynamic; the HubSpot host families are listed
 * there — extend that list, not this file, if HubSpot adds a blocked host).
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

export default function HubSpotChat() {
  const portalId = process.env.NEXT_PUBLIC_HUBSPOT_PORTAL_ID;
  if (!portalId) return null;
  return (
    <Script
      id="hs-script-loader"
      src={`https://js-${HUBSPOT_HUBLET}.hs-scripts.com/${portalId}.js?v=${LOADER_VERSION}`}
      strategy="lazyOnload"
    />
  );
}
