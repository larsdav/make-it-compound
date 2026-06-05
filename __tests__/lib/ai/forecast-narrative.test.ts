/**
 * Tests for lib/ai/forecast-narrative.ts — narrateForecastWeek
 *
 * Contracts:
 *   - Returns cached value on KV HIT (no AI call)
 *   - Returns AI response on cache MISS (and stores in KV)
 *   - Falls back to deterministic string when AI call fails
 *   - Returns fallback when daily AI budget is exhausted
 *   - Fallback text includes bill count + total
 *   - KV cache key includes userId + weekStartDate + fingerprint
 */

import { narrateForecastWeek, type ForecastWeekContext } from "@/lib/ai/forecast-narrative";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const ctx: ForecastWeekContext = {
  weekStartDate:    "2026-06-08",
  startBalanceCents: 150_000,
  endBalanceCents:  -5_000,
  bills: [
    { merchant: "Rent", cents: 150_000 },
    { merchant: "Car Insurance", cents: 12_000 },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.AI.run.mockResolvedValue({ response: "Your rent and car insurance hit the same week." });
  // Ensure budget is not exhausted
  jest.spyOn(env.KV_CACHE, "get").mockImplementation(async (key: string) => {
    if (key.startsWith("ai:calls:")) return "0";
    return null;
  });
});

describe("narrateForecastWeek", () => {
  it("returns the cached narrative without calling AI on a KV HIT", async () => {
    (env.KV_CACHE.get as jest.Mock).mockImplementation(async (key: string) => {
      if (key.startsWith("ai:forecast:")) return "cached forecast narrative";
      if (key.startsWith("ai:calls:")) return "0";
      return null;
    });

    const result = await narrateForecastWeek(USER_A, ctx, env as never);
    expect(result).toBe("cached forecast narrative");
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("calls AI and returns its response on a cache MISS", async () => {
    const result = await narrateForecastWeek(USER_A, ctx, env as never);
    expect(result).toBe("Your rent and car insurance hit the same week.");
    expect(env.AI.run).toHaveBeenCalledTimes(1);
  });

  it("stores the AI result in KV after a cache MISS", async () => {
    await narrateForecastWeek(USER_A, ctx, env as never);
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      expect.stringContaining("ai:forecast:"),
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("returns fallback text when AI.run throws", async () => {
    env.AI.run.mockRejectedValue(new Error("Workers AI unavailable"));
    const result = await narrateForecastWeek(USER_A, ctx, env as never);
    // Fallback includes bill count and total
    expect(result).toContain("2"); // 2 bills
    expect(typeof result).toBe("string");
    expect(result.length).toBeGreaterThan(10);
  });

  it("KV cache key includes userId and weekStartDate", async () => {
    await narrateForecastWeek(USER_A, ctx, env as never);
    // The first put may be the AI budget counter; find the forecast cache put
    const putCalls = (env.KV_CACHE.put as jest.Mock).mock.calls;
    const forecastPut = putCalls.find(([k]: [string]) => k.includes("ai:forecast:"));
    expect(forecastPut).toBeTruthy();
    const putKey = forecastPut![0] as string;
    expect(putKey).toContain(USER_A);
    expect(putKey).toContain("2026-06-08");
  });

  it("fallback text references the bill total in dollars", async () => {
    env.AI.run.mockRejectedValue(new Error("fail"));
    const result = await narrateForecastWeek(USER_A, ctx, env as never);
    // Rent ($1500) + Car Insurance ($120) = $1620
    expect(result).toContain("$1620");
  });
});
