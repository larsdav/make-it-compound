/**
 * Tests for lib/ai/budget.ts — AI call-count circuit breaker.
 */

import {
  aiBudgetExhausted,
  recordAiCalls,
  withAiBudget,
  userBudgetExhausted,
  recordUserCall,
  withUserBudget,
} from "@/lib/ai/budget";

const origCap = process.env.AI_DAILY_CALL_CAP;
const origUserCap = process.env.AI_USER_DAILY_CALL_CAP;
afterEach(() => {
  if (origCap === undefined) delete process.env.AI_DAILY_CALL_CAP;
  else process.env.AI_DAILY_CALL_CAP = origCap;
  if (origUserCap === undefined) delete process.env.AI_USER_DAILY_CALL_CAP;
  else process.env.AI_USER_DAILY_CALL_CAP = origUserCap;
});

function makeKv(stored: string | null = null) {
  return {
    get: jest.fn().mockResolvedValue(stored),
    put: jest.fn().mockResolvedValue(undefined),
  };
}

function makeEnv(kv?: ReturnType<typeof makeKv>) {
  return kv ? { KV_CACHE: kv } : {};
}

describe("aiBudgetExhausted", () => {
  it("fails open when KV_CACHE is absent from env", async () => {
    expect(await aiBudgetExhausted({})).toBe(false);
  });

  it("fails open when KV_CACHE is null", async () => {
    expect(await aiBudgetExhausted({ KV_CACHE: null })).toBe(false);
  });

  it("returns false when counter is below the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    expect(await aiBudgetExhausted(makeEnv(makeKv("100")))).toBe(false);
  });

  it("returns true when counter equals the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "500";
    expect(await aiBudgetExhausted(makeEnv(makeKv("500")))).toBe(true);
  });

  it("returns true when counter exceeds the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "500";
    expect(await aiBudgetExhausted(makeEnv(makeKv("9999")))).toBe(true);
  });

  it("treats a null counter as 0 (no calls yet today)", async () => {
    expect(await aiBudgetExhausted(makeEnv(makeKv(null)))).toBe(false);
  });

  it("fails open when KV.get throws", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV down")), put: jest.fn() };
    expect(await aiBudgetExhausted(makeEnv(kv))).toBe(false);
  });

  it("uses the default cap (50000) when AI_DAILY_CALL_CAP is unset", async () => {
    delete process.env.AI_DAILY_CALL_CAP;
    expect(await aiBudgetExhausted(makeEnv(makeKv("49999")))).toBe(false);
    expect(await aiBudgetExhausted(makeEnv(makeKv("50000")))).toBe(true);
  });

  it("falls back to default cap when AI_DAILY_CALL_CAP is non-numeric", async () => {
    process.env.AI_DAILY_CALL_CAP = "not-a-number";
    expect(await aiBudgetExhausted(makeEnv(makeKv("50000")))).toBe(true);
  });
});

describe("recordAiCalls", () => {
  it("initialises counter to count when key is missing", async () => {
    const kv = makeKv(null);
    await recordAiCalls(makeEnv(kv), 3);
    expect(kv.put).toHaveBeenCalledWith(
      expect.stringMatching(/^ai:calls:/),
      "3",
      expect.objectContaining({ expirationTtl: 25 * 60 * 60 }),
    );
  });

  it("increments the existing counter by count", async () => {
    const kv = makeKv("10");
    await recordAiCalls(makeEnv(kv), 5);
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), "15", expect.any(Object));
  });

  it("defaults count=1 when not specified", async () => {
    const kv = makeKv("0");
    await recordAiCalls(makeEnv(kv));
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), "1", expect.any(Object));
  });

  it("sets expirationTtl to 25 hours (90000 seconds)", async () => {
    const kv = makeKv("0");
    await recordAiCalls(makeEnv(kv));
    const [, , opts] = kv.put.mock.calls[0]!;
    expect((opts as { expirationTtl: number }).expirationTtl).toBe(25 * 3600);
  });

  it("does nothing when KV is absent (no throw)", async () => {
    await expect(recordAiCalls({})).resolves.toBeUndefined();
  });

  it("silently swallows KV errors", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV error")), put: jest.fn() };
    await expect(recordAiCalls(makeEnv(kv))).resolves.toBeUndefined();
  });
});

describe("withAiBudget", () => {
  it("calls run() and records the call when budget is available", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const kv = makeKv("0");
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withAiBudget(makeEnv(kv), "test_feature", run, fallback);

    expect(result).toBe("ai result");
    expect(run).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(kv.put).toHaveBeenCalled();
  });

  it("calls fallback() and skips run() when budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "5";
    const kv = makeKv("5");
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withAiBudget(makeEnv(kv), "test_feature", run, fallback);

    expect(result).toBe("fallback result");
    expect(run).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("propagates errors thrown by run()", async () => {
    const kv = makeKv("0");
    const run = jest.fn().mockRejectedValue(new Error("model unavailable"));

    await expect(
      withAiBudget(makeEnv(kv), "fail_test", run, () => "fallback"),
    ).rejects.toThrow("model unavailable");
  });

  it("records the correct call count when calls param > 1", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const kv = makeKv("10");
    await withAiBudget(makeEnv(kv), "batch_feature", () => Promise.resolve("ok"), () => "fallback", 5);
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), "15", expect.any(Object));
  });
});

describe("userBudgetExhausted", () => {
  it("fails open when KV_CACHE is absent from env", async () => {
    expect(await userBudgetExhausted({}, "user-1")).toBe(false);
  });

  it("returns false when the per-user counter is below the cap", async () => {
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    expect(await userBudgetExhausted(makeEnv(makeKv("49")), "user-1")).toBe(false);
  });

  it("returns true when the per-user counter equals the cap", async () => {
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    expect(await userBudgetExhausted(makeEnv(makeKv("50")), "user-1")).toBe(true);
  });

  it("uses the default cap (50) when AI_USER_DAILY_CALL_CAP is unset", async () => {
    delete process.env.AI_USER_DAILY_CALL_CAP;
    expect(await userBudgetExhausted(makeEnv(makeKv("49")), "user-1")).toBe(false);
    expect(await userBudgetExhausted(makeEnv(makeKv("50")), "user-1")).toBe(true);
  });

  it("reads the per-user counter key", async () => {
    const kv = makeKv("0");
    await userBudgetExhausted(makeEnv(kv), "user-abc");
    expect(kv.get).toHaveBeenCalledWith(expect.stringMatching(/^ai:user:user-abc:\d{4}-\d{2}-\d{2}$/));
  });

  it("fails open when KV.get throws", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV down")), put: jest.fn() };
    expect(await userBudgetExhausted(makeEnv(kv), "user-1")).toBe(false);
  });
});

describe("recordUserCall", () => {
  it("bumps the per-user key with a 25h TTL", async () => {
    const kv = makeKv("4");
    await recordUserCall(makeEnv(kv), "user-abc");
    expect(kv.put).toHaveBeenCalledWith(
      expect.stringMatching(/^ai:user:user-abc:\d{4}-\d{2}-\d{2}$/),
      "5",
      expect.objectContaining({ expirationTtl: 25 * 60 * 60 }),
    );
  });

  it("initialises the counter to 1 when the key is missing", async () => {
    const kv = makeKv(null);
    await recordUserCall(makeEnv(kv), "user-1");
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), "1", expect.any(Object));
  });

  it("does nothing when KV is absent (no throw)", async () => {
    await expect(recordUserCall({}, "user-1")).resolves.toBeUndefined();
  });

  it("silently swallows KV errors", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV error")), put: jest.fn() };
    await expect(recordUserCall(makeEnv(kv), "user-1")).resolves.toBeUndefined();
  });
});

describe("withUserBudget", () => {
  it("runs and records both counters when both budgets are available", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    const kv = makeKv("0");
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withUserBudget(makeEnv(kv), "ask", "user-1", run, fallback);

    expect(result).toBe("ai result");
    expect(fallback).not.toHaveBeenCalled();
    const putKeys = kv.put.mock.calls.map((c) => c[0] as string);
    expect(putKeys.some((k) => k.startsWith("ai:calls:"))).toBe(true);
    expect(putKeys.some((k) => k.startsWith("ai:user:user-1:"))).toBe(true);
  });

  it("falls back without running when the global budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "5";
    const kv = makeKv("5");
    const run = jest.fn();

    const result = await withUserBudget(makeEnv(kv), "ask", "user-1", run, () => "fallback");

    expect(result).toBe("fallback");
    expect(run).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("falls back without running when the per-user budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    process.env.AI_USER_DAILY_CALL_CAP = "5";
    // Global check reads ai:calls (below cap), user check reads ai:user (at cap).
    const kv = {
      get: jest.fn().mockImplementation((key: string) =>
        Promise.resolve(key.startsWith("ai:user:") ? "5" : "0"),
      ),
      put: jest.fn().mockResolvedValue(undefined),
    };
    const run = jest.fn();

    const result = await withUserBudget(makeEnv(kv), "ask", "user-1", run, () => "fallback");

    expect(result).toBe("fallback");
    expect(run).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("propagates errors thrown by run()", async () => {
    const kv = makeKv("0");
    const run = jest.fn().mockRejectedValue(new Error("model unavailable"));
    await expect(
      withUserBudget(makeEnv(kv), "ask", "user-1", run, () => "fallback"),
    ).rejects.toThrow("model unavailable");
  });
});
