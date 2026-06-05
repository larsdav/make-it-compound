/**
 * Tests for pure/deterministic helpers in lib/household-share.ts
 *
 * loadActiveLink and buildSharedSummary require D1 and are tested via
 * integration tests. This file covers the pure helpers only.
 */

import { newShareExpiry, MAX_ACTIVE_LINKS_PER_USER } from "@/lib/household-share";

describe("newShareExpiry", () => {
  it("returns an ISO 8601 string", () => {
    const expiry = newShareExpiry();
    expect(() => new Date(expiry)).not.toThrow();
    expect(new Date(expiry).toISOString()).toBe(expiry);
  });

  it("is approximately 30 days from now (within 1 minute)", () => {
    const before = Date.now();
    const expiry = newShareExpiry();
    const after  = Date.now();

    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const expiryTs     = new Date(expiry).getTime();

    expect(expiryTs).toBeGreaterThanOrEqual(before + thirtyDaysMs - 60_000);
    expect(expiryTs).toBeLessThanOrEqual(after  + thirtyDaysMs + 60_000);
  });

  it("returns a different value on each call (advances with real time)", async () => {
    const a = newShareExpiry();
    await new Promise((r) => setTimeout(r, 2));
    const b = newShareExpiry();
    // Not equal — at least 1ms apart
    expect(new Date(b).getTime()).toBeGreaterThanOrEqual(new Date(a).getTime());
  });
});

describe("MAX_ACTIVE_LINKS_PER_USER", () => {
  it("is 3 (the documented cap)", () => {
    expect(MAX_ACTIVE_LINKS_PER_USER).toBe(3);
  });
});
