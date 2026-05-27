/**
 * Unit tests for lib/rate-limit.ts
 *
 * The rate limiter is the first line of defence on auth, coach-connect,
 * and coach-apply endpoints. Its correctness is critical — a counting bug
 * silently disables limits.
 *
 * We fake Date.now() so tests don't depend on wall-clock timing.
 */

import { rateLimit } from "@/lib/rate-limit";

// The store is module-level state. Re-import between groups to reset it.
// Jest's module registry is cleared between describe blocks via jest.resetModules().

const RealDateNow = Date.now.bind(global.Date);

afterEach(() => {
  // Restore real time and reset the module so the in-process store is wiped.
  global.Date.now = RealDateNow;
  jest.resetModules();
});

function fakeNow(ms: number) {
  global.Date.now = jest.fn().mockReturnValue(ms);
}

describe("basic allow / deny", () => {
  it("allows the first request under the limit", async () => {
    fakeNow(1_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const result = rl("ip:1.2.3.4", 5, 60_000);
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(4);
  });

  it("allows up to the limit and then blocks the next request", async () => {
    fakeNow(1_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:5.6.7.8";
    for (let i = 0; i < 3; i++) rl(key, 3, 60_000);
    const blocked = rl(key, 3, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
  });

  it("remaining decrements with each call", async () => {
    fakeNow(1_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:10.0.0.1";
    const r1 = rl(key, 5, 60_000);
    const r2 = rl(key, 5, 60_000);
    const r3 = rl(key, 5, 60_000);
    expect(r1.remaining).toBe(4);
    expect(r2.remaining).toBe(3);
    expect(r3.remaining).toBe(2);
  });

  it("remaining never goes below 0", async () => {
    fakeNow(1_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:over-limit";
    for (let i = 0; i < 10; i++) rl(key, 2, 60_000);
    const result = rl(key, 2, 60_000);
    expect(result.remaining).toBe(0);
  });
});

describe("window reset", () => {
  it("resets the counter when the window expires", async () => {
    const START = 1_000;
    fakeNow(START);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:reset-test";
    const WINDOW = 5_000;
    const LIMIT = 2;

    rl(key, LIMIT, WINDOW);
    rl(key, LIMIT, WINDOW);
    const blocked = rl(key, LIMIT, WINDOW);
    expect(blocked.allowed).toBe(false);

    // Advance past the window
    fakeNow(START + WINDOW + 1);
    const reset = rl(key, LIMIT, WINDOW);
    expect(reset.allowed).toBe(true);
    expect(reset.remaining).toBe(LIMIT - 1);
  });

  it("expiry boundary: request exactly at resetAt is a new window", async () => {
    const START = 10_000;
    const WINDOW = 1_000;
    fakeNow(START);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:boundary";

    rl(key, 1, WINDOW); // consumes the slot; window resets at START + WINDOW
    fakeNow(START + WINDOW); // exactly at resetAt — treated as expired
    const result = rl(key, 1, WINDOW);
    expect(result.allowed).toBe(true);
  });
});

describe("key isolation", () => {
  it("different keys have independent counters", async () => {
    fakeNow(1_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const keyA = "ip:192.168.1.1";
    const keyB = "email:user@example.com";
    for (let i = 0; i < 3; i++) rl(keyA, 3, 60_000);
    const blockedA = rl(keyA, 3, 60_000);
    const allowedB = rl(keyB, 3, 60_000);
    expect(blockedA.allowed).toBe(false);
    expect(allowedB.allowed).toBe(true);
  });
});

describe("resetAt", () => {
  it("returns a resetAt value in the future", async () => {
    const NOW = 100_000;
    const WINDOW = 30_000;
    fakeNow(NOW);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const result = rl("ip:reset-at-test", 5, WINDOW);
    expect(result.resetAt).toBe(NOW + WINDOW);
  });

  it("resetAt stays constant within the same window", async () => {
    fakeNow(100_000);
    const { rateLimit: rl } = await import("@/lib/rate-limit");
    const key = "ip:constant-reset";
    const r1 = rl(key, 5, 30_000);
    fakeNow(110_000); // time advances but window hasn't expired
    const r2 = rl(key, 5, 30_000);
    expect(r2.resetAt).toBe(r1.resetAt);
  });
});
