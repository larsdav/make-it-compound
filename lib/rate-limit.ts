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
