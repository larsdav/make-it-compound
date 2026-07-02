/**
 * lib/step-up-state — the in-memory step-up proof attached as x-mic-step-up
 * to destructive calls (account delete, export, session revoke, recovery
 * codes). The load-bearing behavior: the token self-expires 10s EARLY so a
 * request never leaves the device with a proof that dies in flight.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearStepUpToken, getStepUpToken, setStepUpToken } from "../../lib/step-up-state";

beforeEach(() => {
  vi.useFakeTimers();
  clearStepUpToken();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("step-up token state", () => {
  it("is null before any step-up", () => {
    expect(getStepUpToken()).toBeNull();
  });

  it("returns the token while fresh", () => {
    setStepUpToken("proof", 5 * 60_000);
    expect(getStepUpToken()).toBe("proof");
    vi.advanceTimersByTime(4 * 60_000);
    expect(getStepUpToken()).toBe("proof");
  });

  it("expires 10 seconds EARLY (in-flight safety margin)", () => {
    setStepUpToken("proof", 60_000);
    vi.advanceTimersByTime(49_000);
    expect(getStepUpToken()).toBe("proof"); // 11s of nominal TTL left
    vi.advanceTimersByTime(1_000);
    expect(getStepUpToken()).toBeNull(); // 10s left nominally → already gone
  });

  it("clears on demand (sign-out path)", () => {
    setStepUpToken("proof", 60_000);
    clearStepUpToken();
    expect(getStepUpToken()).toBeNull();
  });

  it("a new mint replaces the old proof and its clock", () => {
    setStepUpToken("old", 20_000);
    vi.advanceTimersByTime(15_000);
    setStepUpToken("new", 60_000);
    vi.advanceTimersByTime(20_000); // "old" would be long dead
    expect(getStepUpToken()).toBe("new");
  });
});
