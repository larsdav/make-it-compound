/**
 * Tests for lib/ai/insight-cache.ts
 *
 * fridayWeek     — pure date helper, no mocks
 * insightCacheKey / insightDismissedKey — pure key builders
 * getCachedInsight — requires KV + household mock
 */

import {
  fridayWeek,
  insightCacheKey,
  insightDismissedKey,
  getCachedInsight,
} from "@/lib/ai/insight-cache";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  env.KV_CACHE.get.mockResolvedValue(null);
});

// ── fridayWeek ────────────────────────────────────────────────────────────────

describe("fridayWeek", () => {
  it("returns a YYYY-MM-DD string", () => {
    expect(fridayWeek(new Date())).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("the returned date is a Friday (UTC day = 5)", () => {
    const date = new Date(fridayWeek(new Date()) + "T00:00:00Z");
    expect(date.getUTCDay()).toBe(5);
  });

  it("returns the same Friday for every day in that week", () => {
    // Monday–Sunday of the week containing 2026-06-01 (a Monday)
    expect(fridayWeek(new Date("2026-06-01T00:00:00Z"))).toBe("2026-05-29");
    expect(fridayWeek(new Date("2026-06-04T00:00:00Z"))).toBe("2026-05-29"); // Thursday → prev Friday
    expect(fridayWeek(new Date("2026-06-05T00:00:00Z"))).toBe("2026-06-05"); // Friday → itself
    expect(fridayWeek(new Date("2026-06-06T00:00:00Z"))).toBe("2026-06-05");
    expect(fridayWeek(new Date("2026-06-07T00:00:00Z"))).toBe("2026-06-05");
  });

  it("returns itself when the date is already a Friday", () => {
    expect(fridayWeek(new Date("2026-05-29T12:00:00Z"))).toBe("2026-05-29");
  });

  it("handles Saturday correctly (previous Friday)", () => {
    expect(fridayWeek(new Date("2026-05-30T00:00:00Z"))).toBe("2026-05-29");
  });
});

// ── key builders ─────────────────────────────────────────────────────────────

describe("insightCacheKey", () => {
  it("format is insight:v2:<scope>:<week>", () => {
    expect(insightCacheKey("user-abc", "2026-05-29")).toBe("insight:v2:user-abc:2026-05-29");
  });

  it("household scope uses hh: prefix pattern", () => {
    expect(insightCacheKey("hh:hhhh-1234", "2026-05-29")).toBe("insight:v2:hh:hhhh-1234:2026-05-29");
  });
});

describe("insightDismissedKey", () => {
  it("format is insight_dismissed:<userId>:<week>", () => {
    expect(insightDismissedKey(USER_A, "2026-05-29"))
      .toBe(`insight_dismissed:${USER_A}:2026-05-29`);
  });

  it("is user-scoped even within a household", () => {
    const key1 = insightDismissedKey("user-a", "2026-05-29");
    const key2 = insightDismissedKey("user-b", "2026-05-29");
    expect(key1).not.toBe(key2);
  });
});

// ── getCachedInsight ──────────────────────────────────────────────────────────

describe("getCachedInsight", () => {
  it("returns null on cache miss", async () => {
    env.KV_CACHE.get.mockResolvedValue(null);
    const result = await getCachedInsight(USER_A, env as never);
    expect(result).toBeNull();
  });

  it("returns the cached insight with dismissed:false when not dismissed", async () => {
    const payload = JSON.stringify({
      insight:     "Your spending is trending 12% below last month.",
      insightType: "spending_trend",
      generatedAt: "2026-05-30T08:00:00Z",
    });
    env.KV_CACHE.get
      .mockResolvedValueOnce(payload) // insight cache key
      .mockResolvedValueOnce(null);   // dismissed key

    const result = await getCachedInsight(USER_A, env as never);
    expect(result).not.toBeNull();
    expect(result!.insight).toBe("Your spending is trending 12% below last month.");
    expect(result!.insightType).toBe("spending_trend");
    expect(result!.dismissed).toBe(false);
  });

  it("returns dismissed:true when the dismissed key is '1'", async () => {
    const payload = JSON.stringify({
      insight: "Great work!", insightType: "positive", generatedAt: "2026-05-30T00:00:00Z",
    });
    env.KV_CACHE.get
      .mockResolvedValueOnce(payload)
      .mockResolvedValueOnce("1");

    const result = await getCachedInsight(USER_A, env as never);
    expect(result!.dismissed).toBe(true);
  });

  it("uses household scope key when user is in a household", async () => {
    const { getHouseholdKey } = jest.requireMock("@/lib/household") as { getHouseholdKey: jest.Mock };
    getHouseholdKey.mockResolvedValueOnce({ householdId: "hh-1234" });

    const payload = JSON.stringify({ insight: "Household insight", insightType: "spending_trend", generatedAt: "2026-05-30T00:00:00Z" });
    env.KV_CACHE.get
      .mockResolvedValueOnce(payload)
      .mockResolvedValueOnce(null);

    await getCachedInsight(USER_A, env as never);

    // First get() call should use the household scope key
    const firstGetKey = (env.KV_CACHE.get as jest.Mock).mock.calls[0]![0] as string;
    expect(firstGetKey).toContain("hh:");
  });

  it("returns null gracefully when KV throws (fail-safe)", async () => {
    env.KV_CACHE.get.mockRejectedValue(new Error("KV unavailable"));
    const result = await getCachedInsight(USER_A, env as never);
    expect(result).toBeNull();
  });

  it("returns null gracefully when cached JSON is malformed", async () => {
    env.KV_CACHE.get.mockResolvedValueOnce("{bad json").mockResolvedValueOnce(null);
    const result = await getCachedInsight(USER_A, env as never);
    expect(result).toBeNull();
  });
});
