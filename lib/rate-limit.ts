/**
 * Sliding-window rate limiter backed by an in-process Map.
 *
 * Works per-isolate on Cloudflare Workers / Pages Functions. Each edge
 * location enforces limits independently — acceptable for a low-traffic
 * coaching app. Replace the store with Cloudflare KV or Upstash Redis
 * if you need cross-region consistency.
 */

interface Window {
  count: number;
  resetAt: number;
}

const store = new Map<string, Window>();

// Clean up expired entries periodically to avoid unbounded memory growth.
// On Cloudflare Workers the isolate is short-lived, so this rarely matters,
// but it keeps tests clean too.
function prune() {
  const now = Date.now();
  for (const [key, win] of store) {
    if (win.resetAt <= now) store.delete(key);
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

/**
 * @param key      Unique bucket key, e.g. `ip:1.2.3.4` or `email:user@example.com`
 * @param limit    Maximum requests allowed in the window
 * @param windowMs Window duration in milliseconds
 */
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  prune();
  const now = Date.now();
  const existing = store.get(key);

  if (!existing || existing.resetAt <= now) {
    // New window
    const resetAt = now + windowMs;
    store.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: limit - 1, resetAt };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;
  return { allowed, remaining: Math.max(0, limit - existing.count), resetAt: existing.resetAt };
}

/**
 * KV-backed rate limiter — survives across edge isolates.
 *
 * Use this for auth-adjacent limits where the per-isolate `rateLimit()`
 * is exploitable (magic-link issuance, coach connect-code lookups,
 * coach-application submits, anything that gates spam or brute-force).
 *
 * Consistency guarantees (read before changing limits):
 *
 *   • KV eventual consistency (~60s cross-region propagation): a write in
 *     region A may not be visible in region B for up to ~60s. Two requests
 *     routed to different colos can each see an older count and both be
 *     allowed. This is acceptable: a small over-count window is better than
 *     a per-colo free pass.
 *
 *   • Non-atomic read-modify-write: two concurrent requests to the SAME colo
 *     can both read count=N and both write count=N+1, undercounting by one.
 *     At coaching-app scale and the limits in use (5–10 per window) this is
 *     acceptable. The Cloudflare WAF rate rule (scripts/deploy-cf-security.mjs)
 *     is the hard, atomic ceiling — this KV limiter is defense-in-depth only.
 *
 *   Summary: guaranteed to prevent persistent abuse; not guaranteed to enforce
 *   the exact limit to the request under concurrent burst. Do not use this
 *   as the sole control for payment-critical or account-takeover-critical paths.
 *
 * Key prefix is fixed to avoid collisions with other KV consumers.
 */
import type { KVNamespace } from "@cloudflare/workers-types";

interface KvWindow {
  count:   number;
  resetAt: number;
}

const KV_PREFIX = "rl:";

export async function rateLimitKv(
  kv:       KVNamespace,
  key:      string,
  limit:    number,
  windowMs: number,
): Promise<RateLimitResult> {
  const now    = Date.now();
  const fullKey = `${KV_PREFIX}${key}`;

  const raw = await kv.get(fullKey);
  let win: KvWindow | null = null;
  if (raw) {
    try { win = JSON.parse(raw) as KvWindow; } catch { win = null; }
  }

  if (!win || win.resetAt <= now) {
    const next: KvWindow = { count: 1, resetAt: now + windowMs };
    // expirationTtl is whole seconds — round up so the entry outlives the
    // window even on sub-second clocks.
    await kv.put(fullKey, JSON.stringify(next), {
      expirationTtl: Math.max(60, Math.ceil(windowMs / 1000) + 5),
    });
    return { allowed: true, remaining: limit - 1, resetAt: next.resetAt };
  }

  win.count += 1;
  await kv.put(fullKey, JSON.stringify(win), {
    expirationTtl: Math.max(60, Math.ceil((win.resetAt - now) / 1000) + 5),
  });
  return {
    allowed:   win.count <= limit,
    remaining: Math.max(0, limit - win.count),
    resetAt:   win.resetAt,
  };
}
