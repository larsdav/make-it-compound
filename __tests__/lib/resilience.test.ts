/**
 * Tests for lib/resilience.ts and lib/plaid.ts error classification.
 *
 * We use fake timers for back-off delays so the suite runs instantly.
 */

import {
  withTimeout,
  withRetry,
  CircuitBreaker,
  withCircuitBreaker,
  withResilience,
  CircuitOpenError,
  RequestTimeoutError,
} from "@/lib/resilience";
import { classifyPlaidError } from "@/lib/plaid";

// ── withTimeout ───────────────────────────────────────────────────────────────

describe("withTimeout", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("resolves when fn completes before deadline", async () => {
    const result = await withTimeout(() => Promise.resolve(42), 1_000);
    expect(result).toBe(42);
  });

  it("rejects with RequestTimeoutError when fn exceeds deadline", async () => {
    const slow = new Promise<never>(() => {/* never resolves */});
    const race = withTimeout(() => slow, 100);
    jest.advanceTimersByTime(200);
    await expect(race).rejects.toThrow(RequestTimeoutError);
    await expect(race).rejects.toThrow("100ms");
  });

  it("clears the timer when fn resolves so no unhandled rejection fires", async () => {
    const p = withTimeout(() => Promise.resolve("ok"), 500);
    await expect(p).resolves.toBe("ok");
    // Advancing timers should not reject after resolution
    jest.advanceTimersByTime(1_000);
  });
});

// ── withRetry ─────────────────────────────────────────────────────────────────

describe("withRetry", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("returns immediately on first success", async () => {
    const fn = jest.fn().mockResolvedValue("ok");
    const result = await withRetry(fn, { maxAttempts: 3 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries and succeeds on second attempt", async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce("ok");

    const p    = withRetry(fn, { maxAttempts: 3, baseDelayMs: 100 });
    const assertion = expect(p).resolves.toBe("ok");
    await jest.runAllTimersAsync();
    await assertion;
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("throws after exhausting all attempts", async () => {
    const err = new Error("always fails");
    const fn = jest.fn().mockRejectedValue(err);

    const p = withRetry(fn, { maxAttempts: 3, baseDelayMs: 10 });
    // Attach the rejection handler BEFORE advancing timers to avoid
    // an unhandled-rejection warning while timers are flushing.
    const assertion = expect(p).rejects.toBe(err);
    await jest.runAllTimersAsync();
    await assertion;
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry when isRetryable returns false", async () => {
    const err = new Error("permanent");
    const fn  = jest.fn().mockRejectedValue(err);

    await expect(
      withRetry(fn, { maxAttempts: 3, isRetryable: () => false })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("calls onRetry with attempt number and delay", async () => {
    const onRetry = jest.fn();
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValueOnce("done");

    const p = withRetry(fn, { maxAttempts: 3, baseDelayMs: 50, onRetry });
    await jest.runAllTimersAsync();
    await expect(p).resolves.toBe("done");
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0]![0]).toBe(1); // attempt number
  });
});

// ── CircuitBreaker ────────────────────────────────────────────────────────────

describe("CircuitBreaker", () => {
  it("starts CLOSED", () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 3 });
    expect(cb.snapshot().state).toBe("CLOSED");
    expect(cb.isOpen()).toBe(false);
  });

  it("opens after threshold consecutive failures", () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 3 });
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.isOpen()).toBe(false);
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
    expect(cb.snapshot().state).toBe("OPEN");
  });

  it("transitions to HALF_OPEN after resetMs", () => {
    jest.useFakeTimers();
    const cb = new CircuitBreaker({ name: "test", threshold: 1, resetMs: 1_000 });
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);

    jest.advanceTimersByTime(1_001);
    expect(cb.isOpen()).toBe(false); // now HALF_OPEN
    expect(cb.snapshot().state).toBe("HALF_OPEN");
    jest.useRealTimers();
  });

  it("resets to CLOSED on success", () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 1 });
    cb.recordFailure();
    cb.recordSuccess();
    expect(cb.snapshot().state).toBe("CLOSED");
    expect(cb.snapshot().consecutiveFailures).toBe(0);
  });

  it("reconfigure updates threshold", () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 5 });
    cb.reconfigure(2, 30_000);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
  });
});

// ── withCircuitBreaker ────────────────────────────────────────────────────────

describe("withCircuitBreaker", () => {
  it("passes through when circuit is closed", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 5 });
    const result = await withCircuitBreaker(() => Promise.resolve("ok"), cb);
    expect(result).toBe("ok");
    expect(cb.snapshot().consecutiveFailures).toBe(0);
  });

  it("throws CircuitOpenError when circuit is open", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 1, resetMs: 60_000 });
    cb.recordFailure(); // open it
    await expect(withCircuitBreaker(() => Promise.resolve("ok"), cb))
      .rejects.toThrow(CircuitOpenError);
  });

  it("records failure and increments counter on rejection", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 5 });
    await expect(
      withCircuitBreaker(() => Promise.reject(new Error("boom")), cb)
    ).rejects.toThrow("boom");
    expect(cb.snapshot().consecutiveFailures).toBe(1);
  });

  it("records success and clears counter on resolution", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 5 });
    cb.recordFailure();
    cb.recordFailure();
    await withCircuitBreaker(() => Promise.resolve("ok"), cb);
    expect(cb.snapshot().consecutiveFailures).toBe(0);
  });
});

// ── withResilience (composed) ─────────────────────────────────────────────────

describe("withResilience", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("succeeds on first attempt", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 5 });
    const result = await withResilience(() => Promise.resolve(99), cb, { timeoutMs: 500 });
    expect(result).toBe(99);
  });

  it("blocks immediately if circuit is already open", async () => {
    const cb = new CircuitBreaker({ name: "test", threshold: 1, resetMs: 60_000 });
    cb.recordFailure();
    await expect(
      withResilience(() => Promise.resolve("ok"), cb, { timeoutMs: 500 })
    ).rejects.toThrow(CircuitOpenError);
  });

  it("opens the circuit after threshold consecutive call failures", async () => {
    // The circuit breaker counts one failure per withResilience call (after all
    // retries inside that call are exhausted), not per individual retry attempt.
    // threshold=2 means 2 failed calls open the circuit.
    const cb = new CircuitBreaker({ name: "test", threshold: 2, resetMs: 60_000 });
    const fn = jest.fn().mockRejectedValue(new Error("boom"));

    // First call — retries once, then fails → 1 circuit failure recorded
    const p1 = withResilience(fn, cb, { timeoutMs: 500, maxAttempts: 1, baseDelayMs: 10 });
    const a1  = expect(p1).rejects.toThrow();
    await jest.runAllTimersAsync();
    await a1;
    expect(cb.snapshot().state).toBe("CLOSED");
    expect(cb.snapshot().consecutiveFailures).toBe(1);

    // Second call — fails → circuit opens
    const p2 = withResilience(fn, cb, { timeoutMs: 500, maxAttempts: 1, baseDelayMs: 10 });
    const a2  = expect(p2).rejects.toThrow();
    await jest.runAllTimersAsync();
    await a2;
    expect(cb.snapshot().state).toBe("OPEN");
  });
});

// ── classifyPlaidError ────────────────────────────────────────────────────────

describe("classifyPlaidError", () => {
  it("classifies ITEM_LOGIN_REQUIRED as needs_reauth, not retryable", () => {
    const err = {
      response: { status: 400, data: { error_code: "ITEM_LOGIN_REQUIRED", error_type: "ITEM_ERROR" } },
    };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("needs_reauth");
    expect(info.retryable).toBe(false);
    expect(info.userMessage).toContain("re-authorized");
  });

  it("classifies INSTITUTION_DOWN as institution_down, retryable", () => {
    const err = {
      response: { status: 503, data: { error_code: "INSTITUTION_DOWN", error_type: "INSTITUTION_ERROR" } },
    };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("institution_down");
    expect(info.retryable).toBe(true);
  });

  it("classifies RATE_LIMIT_EXCEEDED as rate_limited, retryable", () => {
    const err = {
      response: { status: 429, data: { error_code: "RATE_LIMIT_EXCEEDED", error_type: "API_ERROR" } },
    };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("rate_limited");
    expect(info.retryable).toBe(true);
  });

  it("classifies HTTP 429 with no error_code as rate_limited", () => {
    const err = { response: { status: 429, data: {} } };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("rate_limited");
    expect(info.retryable).toBe(true);
  });

  it("classifies HTTP 500 as transient, retryable", () => {
    const err = { response: { status: 500, data: { error_code: "INTERNAL_SERVER_ERROR", error_type: "API_ERROR" } } };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("transient");
    expect(info.retryable).toBe(true);
  });

  it("classifies INVALID_REQUEST as invalid_request, not retryable", () => {
    const err = {
      response: { status: 400, data: { error_code: "MISSING_FIELDS", error_type: "INVALID_REQUEST" } },
    };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("invalid_request");
    expect(info.retryable).toBe(false);
  });

  it("classifies network error (no response) as transient, retryable", () => {
    const err = { code: "ECONNRESET" };
    const info = classifyPlaidError(err);
    expect(info.category).toBe("transient");
    expect(info.retryable).toBe(true);
  });

  it("classifies CircuitOpenError as circuit_open, not retryable", () => {
    const err = new CircuitOpenError("plaid", 60_000);
    const info = classifyPlaidError(err);
    expect(info.category).toBe("circuit_open");
    expect(info.retryable).toBe(false);
  });

  it("classifies RequestTimeoutError as timeout, retryable", () => {
    const err = new RequestTimeoutError(10_000);
    const info = classifyPlaidError(err);
    expect(info.category).toBe("timeout");
    expect(info.retryable).toBe(true);
  });

  it("returns a user-safe message for unknown errors", () => {
    const err = { response: { status: 400, data: { error_code: "SOME_NEW_CODE", error_type: "SOME_TYPE" } } };
    const info = classifyPlaidError(err);
    expect(info.userMessage).toContain("banking connection error");
  });
});
