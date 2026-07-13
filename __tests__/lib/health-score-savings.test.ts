import { computeHealthScore, type ScoreInputs } from "@/lib/health-score";

/** A baseline input with a neutral/0 savings position; tests override pieces.
 *  All money figures are WINDOW amounts (the caller window-normalizes monthly
 *  figures via monthlyToWindowCents before calling). */
function inputs(over: Partial<ScoreInputs>): ScoreInputs {
  return {
    takeHomeCents: 1_000_00,
    spentCents:    0,
    budgetedCents: 0,
    topCategories: [],
    loggedIn:      false,
    manualAction:  false,
    ...over,
  };
}

describe("health-score savings factor", () => {
  test("legacy net rate unchanged when no pre-tax/gross is provided", () => {
    // Take-home 1000. Spent 800 → 20% saved → tops out at 25.
    expect(computeHealthScore(inputs({ spentCents: 800_00 })).components.savingsRate).toBe(25);
    // Spent everything → 0% → 0 points.
    expect(computeHealthScore(inputs({ spentCents: 1_000_00 })).components.savingsRate).toBe(0);
    // 10% saved → half the band → 13 (12.5 rounds up).
    expect(computeHealthScore(inputs({ spentCents: 900_00 })).components.savingsRate).toBe(13);
  });

  test("unknown income stays neutral at 12", () => {
    expect(computeHealthScore(inputs({ takeHomeCents: 0 })).components.savingsRate).toBe(12);
  });

  test("pre-tax saving lifts the factor even at break-even cash flow", () => {
    // Take-home 1000, spent 1000 → 0 cash surplus. But 200 window 401k.
    // FIRE: saved 200 / income 1200 = 16.7% → round(16.7/20*25) = 21 (vs 0 before).
    const c = computeHealthScore(inputs({
      spentCents: 1_000_00, pretax401kCents: 200_00,
    })).components;
    expect(c.savingsRate).toBe(21);
  });

  test("declared gross folds in taxes and lowers the factor (honest % of gross)", () => {
    // Take-home 1000, spent 800 → 200 surplus. 401k 200.
    // FIRE saved 400 / income 1200 = 33% → 25.
    const fire = computeHealthScore(inputs({
      spentCents: 800_00, pretax401kCents: 200_00,
    })).components.savingsRate;
    expect(fire).toBe(25);
    // With gross 2500: income 2500, saved 400 → 16% → 20.
    const gross = computeHealthScore(inputs({
      spentCents: 800_00, pretax401kCents: 200_00, grossIncomeCents: 2_500_00,
    })).components.savingsRate;
    expect(gross).toBe(20);
    expect(gross).toBeLessThan(fire);
  });
});
