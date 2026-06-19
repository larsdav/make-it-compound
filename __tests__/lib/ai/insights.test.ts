/**
 * Tests for lib/ai/insights.ts — the empty-data guard that prevents the model
 * from fabricating spending numbers for users with no transaction history
 * (the "weekly insight shows numbers that aren't mine" bug).
 */

import { generateInsight, fallbackInsight } from "@/lib/ai/insights";

// Minimal env: no KV_CACHE / DB_CORE, so isAiOptedOut fails open (not opted
// out) and we can assert the model is never invoked.
function makeEnv(run: jest.Mock) {
  return { AI: { run } } as never;
}

describe("generateInsight — empty-data guard", () => {
  it("returns null WITHOUT calling the model when there are no top categories", async () => {
    const run = jest.fn();
    const result = await generateInsight(
      {
        userId: "u1",
        monthlyTakeHomeCents: 500_000,
        biggestStress: "not_enough_month",
        topCategories: [],
        variant: "weekly",
      },
      makeEnv(run),
    );
    expect(result).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("returns null without calling the model when topCategories is undefined", async () => {
    const run = jest.fn();
    const result = await generateInsight(
      { userId: "u1", biggestStress: null, variant: "onboarding" },
      makeEnv(run),
    );
    expect(result).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("fallbackInsight", () => {
  it("returns an honest, number-free message keyed by stress", () => {
    const r = fallbackInsight("credit_card_debt");
    expect(r.insightType).toBe("debt");
    expect(r.insight).toMatch(/interest/i);
  });

  it("defaults gracefully when stress is null", () => {
    const r = fallbackInsight(null);
    expect(typeof r.insight).toBe("string");
    expect(r.insight.length).toBeGreaterThan(0);
  });
});
