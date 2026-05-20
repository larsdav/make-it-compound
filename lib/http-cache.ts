/**
 * Shared Cache-Control header helpers for JSON API responses.
 *
 * Rules of thumb:
 *   • Anything per-user MUST use `private` so shared caches (Cloudflare's
 *     edge, corporate proxies) never cache it across users.
 *   • `stale-while-revalidate` lets the browser serve a slightly stale
 *     response from disk INSTANTLY on revisit while it kicks off a
 *     background revalidate. Massive perceived-perf win for back-button +
 *     dashboard re-mount.
 *   • `no-store` is the right choice for write endpoints and anything
 *     auth-state-sensitive. Don't reach for it on read endpoints — it
 *     defeats every layer of cache.
 */

import { NextResponse } from "next/server";

interface JsonOpts {
  status?:        number;
  headers?:       HeadersInit;
  /** Seconds — how long the browser can serve a fresh response without revalidating. */
  maxAge?:        number;
  /** Seconds — how long after maxAge expires the browser can serve a stale response while it refreshes in the background. */
  staleWhileRevalidate?: number;
}

/**
 * Per-user JSON response with sensible browser caching defaults.
 * The default policy: 60s fresh, 5min stale-while-revalidate. Cloudflare's
 * edge will NEVER cache it because of `private`.
 */
export function jsonPrivate(body: unknown, opts: JsonOpts = {}): NextResponse {
  const maxAge = opts.maxAge ?? 60;
  const swr    = opts.staleWhileRevalidate ?? 300;
  const headers = new Headers(opts.headers);
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", `private, max-age=${maxAge}, stale-while-revalidate=${swr}`);
  }
  return NextResponse.json(body, { status: opts.status ?? 200, headers });
}
