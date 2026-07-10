/**
 * Bounded cache for Plaid webhook-verification JWKs, keyed by JWT `kid`.
 *
 * `/webhook_verification_key/get` is a real Plaid API call. Plaid's own docs
 * recommend caching the result — keys rotate rarely, so hitting the endpoint
 * on EVERY inbound webhook delivery (app/api/plaid/webhook/route.ts) is
 * wasted work at any real webhook volume. Module-level, insertion-order
 * evicted at MAX_ENTRIES — Plaid has never had anywhere near that many
 * concurrent kids in production; this is a memory bound, not a real
 * cache-pressure scenario.
 *
 * A cache entry that FAILS signature verification is dropped by the caller
 * (`invalidateCachedWebhookVerificationKey`) so the next lookup is a genuine
 * miss and forces a fresh fetch — the rotation edge case, where Plaid issued
 * a new key and our cached one is now stale.
 *
 * Mirrors the single-slot memoization style of lib/push/web-push.ts's
 * `signKeyCache`, generalized to a small Map because Plaid `kid`s rotate (a
 * single slot would thrash between the old and new key on every rotation
 * instead of tolerating both briefly).
 */

import type { PlaidVerificationKey } from "@/schemas/plaid";

const MAX_ENTRIES = 10;

// Insertion-order Map — the oldest entry is always `cache.keys().next()`.
const cache = new Map<string, PlaidVerificationKey>();

/** Read a cached verification key for `kid`, or undefined on a miss. */
export function getCachedWebhookVerificationKey(kid: string): PlaidVerificationKey | undefined {
  return cache.get(kid);
}

/** Store `key` for `kid`, evicting the oldest entry first if at capacity. */
export function setCachedWebhookVerificationKey(kid: string, key: PlaidVerificationKey): void {
  if (!cache.has(kid) && cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(kid, key);
}

/** Drop a cached key so the next lookup is a miss — used when a cached key
 *  fails signature verification (the rotation edge case). */
export function invalidateCachedWebhookVerificationKey(kid: string): void {
  cache.delete(kid);
}

/** Test-only: clear all entries. Jest files that don't call
 *  jest.resetModules() between cases must call this in beforeEach to avoid
 *  cross-test leakage of this module-level cache. */
export function __resetWebhookVerificationKeyCacheForTests(): void {
  cache.clear();
}
