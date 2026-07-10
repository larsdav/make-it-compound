/**
 * Unit tests for lib/plaid/webhook-jwk-cache.ts — the bounded, insertion-
 * order-evicted cache keyed by Plaid webhook-verification JWT `kid`.
 *
 * Integration-level caching behavior (fetch-once-per-kid, refetch-once on a
 * cached-key verification failure) is covered end-to-end in
 * __tests__/app/api/plaid/webhook.test.ts; this file pins the cache's own
 * get/set/evict/invalidate contract in isolation.
 */

import {
  getCachedWebhookVerificationKey,
  setCachedWebhookVerificationKey,
  invalidateCachedWebhookVerificationKey,
  __resetWebhookVerificationKeyCacheForTests,
} from "@/lib/plaid/webhook-jwk-cache";
import type { PlaidVerificationKey } from "@/schemas/plaid";

function key(kid: string): PlaidVerificationKey {
  return { key: { alg: "ES256", kid, kty: "EC", use: "sig" } };
}

beforeEach(() => {
  __resetWebhookVerificationKeyCacheForTests();
});

describe("webhook-jwk-cache", () => {
  it("returns undefined on a miss", () => {
    expect(getCachedWebhookVerificationKey("kid-1")).toBeUndefined();
  });

  it("returns the stored value on a hit", () => {
    setCachedWebhookVerificationKey("kid-1", key("kid-1"));
    expect(getCachedWebhookVerificationKey("kid-1")).toEqual(key("kid-1"));
  });

  it("overwrites an existing entry for the same kid", () => {
    setCachedWebhookVerificationKey("kid-1", key("kid-1"));
    const updated: PlaidVerificationKey = { key: { alg: "ES256", kid: "kid-1", kty: "EC", use: "sig", expired_at: 12345 } };
    setCachedWebhookVerificationKey("kid-1", updated);
    expect(getCachedWebhookVerificationKey("kid-1")).toEqual(updated);
  });

  it("invalidate drops the entry so the next get is a miss", () => {
    setCachedWebhookVerificationKey("kid-1", key("kid-1"));
    invalidateCachedWebhookVerificationKey("kid-1");
    expect(getCachedWebhookVerificationKey("kid-1")).toBeUndefined();
  });

  it("invalidating an absent kid is a safe no-op", () => {
    expect(() => invalidateCachedWebhookVerificationKey("never-set")).not.toThrow();
  });

  it("keeps entries for distinct kids independent", () => {
    setCachedWebhookVerificationKey("kid-a", key("kid-a"));
    setCachedWebhookVerificationKey("kid-b", key("kid-b"));
    invalidateCachedWebhookVerificationKey("kid-a");
    expect(getCachedWebhookVerificationKey("kid-a")).toBeUndefined();
    expect(getCachedWebhookVerificationKey("kid-b")).toEqual(key("kid-b"));
  });

  it("evicts the oldest entry once beyond the bound (insertion-order)", () => {
    for (let i = 0; i < 10; i++) setCachedWebhookVerificationKey(`k${i}`, key(`k${i}`));
    // All 10 fit within the bound.
    expect(getCachedWebhookVerificationKey("k0")).toBeDefined();

    // The 11th insertion evicts k0 (the oldest).
    setCachedWebhookVerificationKey("k10", key("k10"));
    expect(getCachedWebhookVerificationKey("k0")).toBeUndefined();
    expect(getCachedWebhookVerificationKey("k1")).toBeDefined();
    expect(getCachedWebhookVerificationKey("k10")).toBeDefined();
  });

  it("re-setting an existing kid does not evict anything (still within bound)", () => {
    for (let i = 0; i < 10; i++) setCachedWebhookVerificationKey(`k${i}`, key(`k${i}`));
    setCachedWebhookVerificationKey("k0", key("k0-updated"));
    expect(getCachedWebhookVerificationKey("k0")).toEqual(key("k0-updated"));
    // Nothing was evicted — every original entry is still present.
    for (let i = 1; i < 10; i++) {
      expect(getCachedWebhookVerificationKey(`k${i}`)).toBeDefined();
    }
  });

  it("__resetWebhookVerificationKeyCacheForTests clears every entry", () => {
    setCachedWebhookVerificationKey("kid-1", key("kid-1"));
    setCachedWebhookVerificationKey("kid-2", key("kid-2"));
    __resetWebhookVerificationKeyCacheForTests();
    expect(getCachedWebhookVerificationKey("kid-1")).toBeUndefined();
    expect(getCachedWebhookVerificationKey("kid-2")).toBeUndefined();
  });
});
